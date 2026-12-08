// 플러그인의 AI 쪽 MCP 서버(requires.external[].ai, rawdev 2026-12-08, AK evt_4aeadcbe)를 대화창마다 등록하는 일의 시험. 네 대화창의 명령과 설정
// 항목(Windows 와 그 밖), 가짜 which 와 run 으로 등록하기, aic plugin mcp 명령(--print, 모르는 플러그인, ai 가 없는 플러그인), 그리고 시작 틀로 만든
// 플러그인을 임시 데이터 폴더에 설치해 임시 Claude Desktop 설정 파일에 등록한 뒤 그 항목대로 가짜 MCP 서버를 띄워 도구를 읽는 데까지 본다.
// 이 PC 의 실제 대화창 설정은 건드리지 않는다. 등록을 실제로 하는 명령은 --config 를 준 claude-desktop 만 부른다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { checkManifest, type ExternalAi, type Manifest } from '../../manifest/src/index.ts';
import { PluginRunner } from '../../core/src/index.ts';
import { aiServerHint, aiServerLines, aiServersOf, clientPlan, findAiServers, launchLine, planLines, registerAiServers, type AiServer } from './plugin-mcp.ts';
import { inspectLines, installFolder, newPlugin, packPlugin } from './plugins.ts';
import { pluginMcpCommand } from './app.ts';
import { defaultDataDir, layout, type Layout } from './paths.ts';
import { CLIENTS, type RunResult, type SetupEnv } from './setup.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const l = layout(here);
const temps: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-plugin-mcp-'));
  temps.push(d);
  return d;
};
after(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

const AI: ExternalAi = { server: 'acme-tools', command: 'npx', args: ['-y', '@acme/mcp@1.4.2', '--team', 'Acme Team'], tools: ['acme_read', 'acme_write'] };
const AI_HTTP: ExternalAi = { server: 'acme-http', url: 'https://mcp.acme.test/mcp?team=a', tools: ['acme_read'] };
const server = (ai: ExternalAi, note?: string): AiServer => ({ plugin: 'acme.tools', version: '0.1.0', name: 'Acme Tools', ...(note ? { note } : {}), ai });

function fakeEnv(found: Record<string, string | null>, results: Record<string, RunResult> = {}, platform: NodeJS.Platform = 'linux') {
  const calls: { file: string; args: string[] }[] = [];
  const lines: string[] = [];
  const env: SetupEnv = {
    platform,
    env: {},
    home: '/home/a',
    cwd: '/work',
    which: (c) => found[c] ?? null,
    run: (file, args) => {
      calls.push({ file, args });
      return results[args.slice(0, 2).join(' ')] ?? { status: 0, stdout: '', stderr: '' };
    },
    log: (line) => lines.push(line),
  };
  return { env, calls, lines };
}

test('대화창마다의 명령(posix): -- 와 옵션 자리는 setup.ts 와 같고, 빈칸이 든 인자는 큰따옴표로 감싼다', () => {
  const p = 'linux';
  assert.deepEqual(planLines(AI, 'claude-code', p), ['claude mcp add --scope user acme-tools -- npx -y @acme/mcp@1.4.2 --team "Acme Team"']);
  assert.deepEqual(planLines(AI, 'codex', p), ['codex mcp add acme-tools -- npx -y @acme/mcp@1.4.2 --team "Acme Team"']);
  assert.deepEqual(planLines(AI, 'gemini-cli', p), ['gemini mcp add --scope user acme-tools npx -- -y @acme/mcp@1.4.2 --team "Acme Team"']);
  assert.deepEqual(planLines(AI, 'claude-desktop', p).join('\n'), JSON.stringify({ mcpServers: { 'acme-tools': { command: 'npx', args: ['-y', '@acme/mcp@1.4.2', '--team', 'Acme Team'] } } }, null, 2));
  assert.equal(launchLine(AI, p), 'The chat app runs: npx -y @acme/mcp@1.4.2 --team "Acme Team"');
  // 지우는 명령은 같은 범위와 이름이다
  assert.deepEqual(clientPlan(AI, 'claude-code', p), { kind: 'command', file: 'claude', add: ['mcp', 'add', '--scope', 'user', 'acme-tools', '--', 'npx', '-y', '@acme/mcp@1.4.2', '--team', 'Acme Team'], remove: ['mcp', 'remove', '--scope', 'user', 'acme-tools'] });
  assert.deepEqual((clientPlan(AI, 'codex', p) as { remove: string[] }).remove, ['mcp', 'remove', 'acme-tools']);
  assert.deepEqual((clientPlan(AI, 'gemini-cli', p) as { remove: string[] }).remove, ['mcp', 'remove', '--scope', 'user', 'acme-tools']);
  // 인자가 없으면 gemini 에 -- 를 붙이지 않는다
  assert.deepEqual(planLines({ server: 'u', command: 'uvx', tools: ['t'] }, 'gemini-cli', p), ['gemini mcp add --scope user u uvx']);
});

test('대화창마다의 명령(Windows): npx 는 cmd /c 로 감싸고 다른 프로그램은 그대로다', () => {
  const p = 'win32';
  assert.deepEqual(planLines(AI, 'claude-code', p), ['claude mcp add --scope user acme-tools -- cmd /c npx -y @acme/mcp@1.4.2 --team "Acme Team"']);
  assert.deepEqual(planLines(AI, 'codex', p), ['codex mcp add acme-tools -- cmd /c npx -y @acme/mcp@1.4.2 --team "Acme Team"']);
  assert.deepEqual(planLines(AI, 'gemini-cli', p), ['gemini mcp add --scope user acme-tools cmd -- /c npx -y @acme/mcp@1.4.2 --team "Acme Team"']);
  assert.deepEqual(planLines(AI, 'claude-desktop', p).join('\n'), JSON.stringify({ mcpServers: { 'acme-tools': { command: 'cmd', args: ['/c', 'npx', '-y', '@acme/mcp@1.4.2', '--team', 'Acme Team'] } } }, null, 2));
  assert.equal(launchLine(AI, p), 'The chat app runs: cmd /c npx -y @acme/mcp@1.4.2 --team "Acme Team"');
  for (const command of ['uvx', 'node', 'python', 'python3', 'docker']) {
    assert.deepEqual(planLines({ ...AI, command }, 'claude-code', p), [`claude mcp add --scope user acme-tools -- ${command} -y @acme/mcp@1.4.2 --team "Acme Team"`], command);
  }
});

test('HTTP 서버(url): Claude Code 와 Gemini CLI 는 --transport http, Codex 는 --url 이고, Claude Desktop 은 할 일의 글만 보인다', () => {
  for (const p of ['linux', 'win32'] as const) {
    assert.deepEqual(planLines(AI_HTTP, 'claude-code', p), ['claude mcp add --scope user --transport http acme-http "https://mcp.acme.test/mcp?team=a"']);
    assert.deepEqual(planLines(AI_HTTP, 'codex', p), ['codex mcp add acme-http --url "https://mcp.acme.test/mcp?team=a"']);
    assert.deepEqual(planLines(AI_HTTP, 'gemini-cli', p), ['gemini mcp add --scope user --transport http acme-http "https://mcp.acme.test/mcp?team=a"']);
    const desktop = clientPlan(AI_HTTP, 'claude-desktop', p);
    assert.equal(desktop.kind, 'manual');
    assert.match((desktop as { lines: string[] }).lines[0], /does not take an HTTP server in its settings file\. .*custom connector .* https:\/\/mcp\.acme\.test\/mcp\?team=a$/);
    assert.equal(launchLine(AI_HTTP, p), 'The chat app connects to: https://mcp.acme.test/mcp?team=a');
  }
});

test('aic plugin mcp 의 출력: --client 가 없으면 네 대화창 모두, 있으면 그것 하나이고, 올린 사람의 글은 터미널을 바꾸는 글자를 뺀다', () => {
  const all = aiServerLines('acme.tools', '0.1.0', [server(AI, 'Gives the AI\u001b[31m tools')], null, 'linux', '/home/a/cd.json');
  assert.equal(all[0], 'acme.tools 0.1.0 declares an MCP server for the AI. Each chat app keeps its own list of MCP servers, so register it in the chat app you use.');
  assert.ok(all.includes('acme-tools (Acme Tools): the AI sees the tools acme_read, acme_write'));
  assert.ok(all.includes('  Note from the uploader: Gives the AI [31m tools'), all.join('\n'));
  assert.ok(!all.join('\n').includes('\u001b'));
  for (const title of ['  Claude Code:', '  Claude Desktop (settings file /home/a/cd.json):', '  Codex:', '  Gemini CLI:']) assert.ok(all.includes(title), title);
  const one = aiServerLines('acme.tools', '0.1.0', [server(AI)], 'codex', 'linux', null);
  assert.deepEqual(one.slice(1), [
    'acme-tools (Acme Tools): the AI sees the tools acme_read, acme_write',
    '  The chat app runs: npx -y @acme/mcp@1.4.2 --team "Acme Team"',
    '  Codex:',
    '    codex mcp add acme-tools -- npx -y @acme/mcp@1.4.2 --team "Acme Team"',
  ]);
  assert.equal(aiServerHint('acme.tools', 1, null), `To register it, run aic plugin mcp acme.tools --client <${CLIENTS.join('|')}>. Then restart the chat app.`);
  assert.equal(aiServerHint('acme.tools', 2, 'codex'), 'To register them, run aic plugin mcp acme.tools --client codex. Then restart the chat app.');
  // 설정 파일이 없는 운영체제
  assert.ok(aiServerLines('acme.tools', '0.1.0', [server(AI)], 'claude-desktop', 'linux', null).includes('  Claude Desktop (settings file not available on this operating system):'));
});

test('등록(가짜 which 와 run): 명령이 있으면 같은 이름을 지운 뒤 더하고, 실패하면 던지고, 없으면 할 일을 출력한다', () => {
  const code = fakeEnv({ claude: '/bin/claude' });
  assert.deepEqual(registerAiServers([server(AI)], 'claude-code', code.env), [{ server: 'acme-tools', outcome: 'registered' }]);
  assert.deepEqual(code.calls, [
    { file: '/bin/claude', args: ['mcp', 'remove', '--scope', 'user', 'acme-tools'] },
    { file: '/bin/claude', args: ['mcp', 'add', '--scope', 'user', 'acme-tools', '--', 'npx', '-y', '@acme/mcp@1.4.2', '--team', 'Acme Team'] },
  ]);
  assert.match(code.lines.at(-1)!, /^Registered acme-tools in Claude Code \(scope user\)\. Restart Claude Code/);

  // 서버가 둘이면 차례로 등록한다. Windows 면 cmd /c 로 감싼 명령이다
  const codex = fakeEnv({ codex: 'C:\\bin\\codex.cmd' }, {}, 'win32');
  registerAiServers([server(AI), server(AI_HTTP)], 'codex', codex.env);
  assert.deepEqual(codex.calls.map((c) => c.args), [
    ['mcp', 'remove', 'acme-tools'],
    ['mcp', 'add', 'acme-tools', '--', 'cmd', '/c', 'npx', '-y', '@acme/mcp@1.4.2', '--team', 'Acme Team'],
    ['mcp', 'remove', 'acme-http'],
    ['mcp', 'add', 'acme-http', '--url', 'https://mcp.acme.test/mcp?team=a'],
  ]);

  const gemini = fakeEnv({ gemini: '/bin/gemini' });
  registerAiServers([server(AI)], 'gemini-cli', gemini.env);
  assert.deepEqual(gemini.calls.map((c) => c.args), [
    ['mcp', 'remove', '--scope', 'user', 'acme-tools'],
    ['mcp', 'add', '--scope', 'user', 'acme-tools', 'npx', '--', '-y', '@acme/mcp@1.4.2', '--team', 'Acme Team'],
  ]);

  const failing = fakeEnv({ claude: '/bin/claude' }, { 'mcp add': { status: 1, stdout: '', stderr: '거절' } });
  assert.throws(() => registerAiServers([server(AI)], 'claude-code', failing.env), /claude mcp add failed \(exit code 1\)\.\n거절/);

  // 명령이 없으면 사람이 돌릴 명령과 손으로 넣을 설정을 출력한다
  const noClaude = fakeEnv({});
  assert.deepEqual(registerAiServers([server(AI)], 'claude-code', noClaude.env), [{ server: 'acme-tools', outcome: 'manual' }]);
  assert.deepEqual(noClaude.calls, []);
  assert.ok(noClaude.lines.includes('claude mcp add --scope user acme-tools -- npx -y @acme/mcp@1.4.2 --team "Acme Team"'));
  const noCodex = fakeEnv({});
  registerAiServers([server(AI)], 'codex', noCodex.env);
  assert.ok(noCodex.lines.includes("[mcp_servers.acme-tools]\ncommand = 'npx'\nargs = ['-y', '@acme/mcp@1.4.2', '--team', 'Acme Team']"), noCodex.lines.join('\n'));
  const noGemini = fakeEnv({});
  registerAiServers([server(AI)], 'gemini-cli', noGemini.env);
  assert.ok(noGemini.lines.some((x) => x.includes('"acme-tools": {') && x.includes('"command": "npx"')));
  const noGeminiHttp = fakeEnv({});
  registerAiServers([server(AI_HTTP)], 'gemini-cli', noGeminiHttp.env);
  assert.ok(noGeminiHttp.lines.includes('gemini mcp add --scope user --transport http acme-http "https://mcp.acme.test/mcp?team=a"'));
  assert.ok(!noGeminiHttp.lines.some((x) => x.includes('mcpServers')), 'HTTP 서버는 명령만 보인다');
});

test('등록(Claude Desktop): 설정 파일에 그 서버만 더하고, 다른 서버와 칸, 사람이 넣은 env 는 그대로 두고, 원래 파일을 남긴다. HTTP 서버는 쓰지 않는다', () => {
  const dir = tmp();
  const file = path.join(dir, 'claude_desktop_config.json');
  const original = `${JSON.stringify({ mcpServers: { other: { command: 'x', args: [] }, 'acme-tools': { command: 'old', args: [], env: { ACME_KEY: 'from-the-person' } } }, theme: 'dark' }, null, 2)}\n`;
  fs.writeFileSync(file, original);
  const { env, lines } = fakeEnv({});
  assert.deepEqual(registerAiServers([server(AI), server({ ...AI, server: 'acme-two', args: ['acme-two'] }), server(AI_HTTP)], 'claude-desktop', env, { config: file }), [
    { server: 'acme-http', outcome: 'manual' },
    { server: 'acme-tools', outcome: 'registered', file },
    { server: 'acme-two', outcome: 'registered', file },
  ]);
  const written = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(written, {
    mcpServers: {
      other: { command: 'x', args: [] },
      'acme-tools': { command: 'npx', args: ['-y', '@acme/mcp@1.4.2', '--team', 'Acme Team'], env: { ACME_KEY: 'from-the-person' } },
      'acme-two': { command: 'npx', args: ['acme-two'] },
    },
    theme: 'dark',
  });
  assert.equal(fs.readFileSync(`${file}.aic-bak`, 'utf8'), original);
  assert.ok(lines.some((x) => /custom connector/.test(x)));
  assert.ok(lines.includes(`Added acme-tools, acme-two to the Claude Desktop settings (${file}). Quit Claude Desktop completely and start it again.`));

  // JSON 이 아닌 파일은 고치지 않는다
  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(broken, '{ "mcpServers": ');
  assert.throws(() => registerAiServers([server(AI)], 'claude-desktop', env, { config: broken }), /so it was not changed/);
  assert.equal(fs.readFileSync(broken, 'utf8'), '{ "mcpServers": ');
  // 설정 파일이 없는 운영체제면 넣을 항목을 출력한다
  const linux = fakeEnv({});
  assert.deepEqual(registerAiServers([server(AI)], 'claude-desktop', linux.env), [{ server: 'acme-tools', outcome: 'manual' }]);
  assert.ok(linux.lines.some((x) => x.includes('"acme-tools"')));
});

test('AI 에게 알리는 등록 명령: setup 명령처럼 npm 으로 설치한 aic 는 이름만, 그 밖은 node 와 파일 경로이고, 기본값과 다른 데이터 폴더만 붙인다. other 는 --client 가 없다', () => {
  const installed: Layout = { ...l, mode: 'installed', root: path.join(os.tmpdir(), 'lib', 'node_modules', 'aicommunicator') };
  assert.equal(pluginMcpCommand(installed, 'acme.tools', 'claude-code', defaultDataDir()), 'aic plugin mcp acme.tools --client claude-code');
  assert.equal(pluginMcpCommand(installed, 'acme.tools', 'other', defaultDataDir()), 'aic plugin mcp acme.tools');
  assert.equal(pluginMcpCommand(installed, 'acme.tools', 'codex', 'C:\\Users\\a b\\aic'), `aic plugin mcp acme.tools --client codex --data ${JSON.stringify(path.resolve('C:\\Users\\a b\\aic').replace(/\\/g, '/'))}`);
  const source = pluginMcpCommand(l, 'acme.tools', 'gemini-cli', defaultDataDir());
  assert.ok(source.startsWith(process.execPath.includes(' ') ? `"${process.execPath.replace(/\\/g, '/')}"` : process.execPath.replace(/\\/g, '/')), source);
  assert.ok(source.endsWith(' plugin mcp acme.tools --client gemini-cli'), source);
});

test('이 컴퓨터의 플러그인 찾기: 함께 든 것과 설치한 것 가운데 높은 버전이고, 검사를 지나지 못한 manifest 와 없는 플러그인은 없는 것이다', () => {
  const bundled = tmp();
  const data = tmp();
  const write = (root: string, m: Record<string, unknown>) => {
    const dir = path.join(root, `plugin-${m.id}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m));
  };
  const entry = { name: 'Acme Tools', kind: 'mcp', account: 'none', install: true, ai: AI };
  write(bundled, { id: 'acme.tools', version: '0.1.0', dataVersion: 1, logic: 'logic.js' });
  write(path.join(data, 'plugins'), { id: 'acme.tools', version: '0.2.0', dataVersion: 1, logic: 'logic.js', requires: { os: 'any', external: [entry] } });
  write(path.join(data, 'plugins'), { id: 'acme.broken', version: '0.1.0', dataVersion: 1, logic: 'logic.js', requires: { os: 'any', external: [{ ...entry, ai: { ...AI, command: 'bash' } }] } });
  const found = findAiServers(bundled, data, 'acme.tools');
  assert.equal(found?.version, '0.2.0');
  assert.deepEqual(found?.servers, [{ plugin: 'acme.tools', version: '0.2.0', name: 'Acme Tools', ai: AI }]);
  assert.equal(findAiServers(bundled, data, 'acme.broken'), null);
  assert.equal(findAiServers(bundled, data, 'acme.nothere'), null);
  assert.deepEqual(aiServersOf({ id: 'a.b', version: '1.0.0', dataVersion: 1, logic: 'x.js' } as Manifest), []);
});

test('aic plugin mcp 명령: 보이기, --print, 모르는 플러그인과 ai 가 없는 플러그인은 1, 틀린 --client 는 2, 묻지 못하면 등록하지 않는다. 시작 틀로 만든 플러그인을 설치해 임시 Claude Desktop 설정에 등록하고 그 항목대로 가짜 MCP 서버의 도구를 읽는다', { timeout: 180_000 }, async () => {
  const cwd = tmp();
  const data = tmp();
  const aic = (...args: string[]) => spawnSync(process.execPath, [...l.nodeArgs, ...args, '--data', data], { encoding: 'utf8', cwd, env: { ...process.env, AIC_NO_BROWSER: '1' } });

  // 시작 틀로 만든 플러그인에 AI 쪽 MCP 서버를 밝힌다. 서버는 이 저장소의 가짜 서버이고 경로는 빗금으로 쓴다(manifest 가 역빗금을 받지 않는다)
  const fixture = path.join(repo, 'tests', 'fixtures', 'ai-server.mjs').replace(/\\/g, '/');
  const dir = path.join(cwd, 'plugin-aiserver');
  newPlugin(l.templateDir, 'test.aiserver', dir);
  const manifestFile = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  manifest.requires = { os: 'any', external: [{ name: 'Echo for the AI', kind: 'mcp', account: 'none', install: true, note: 'Gives the AI the echo tool.', ai: { server: 'test-echo', command: 'node', args: [fixture], tools: ['echo_ai'] } }] };
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  assert.equal(checkManifest(manifest), null);
  // pack 과 사이트 검사가 받고, install 이 ai 칸을 그대로 둔다
  const runner = await PluginRunner.create();
  const packed = packPlugin(dir, runner);
  assert.equal(packed.registryProblem, null);
  assert.deepEqual(packed.bundle.manifest.requires, manifest.requires);
  // aic plugin inspect 는 설치 전에 대화창이 무엇을 켜는지 보인다
  const inspected = inspectLines(path.join(cwd, 'inspect'), { bundle: packed.bundle, from: 'file', owner: null, siteChecked: false, deprecated: null }, { advisories: [] });
  assert.ok(inspected.includes(`    MCP server for the AI test-echo: the chat app runs node ${fixture}, tools echo_ai. It is registered only when you run aic plugin mcp test.aiserver --client <chat app>`), inspected.join('\n'));
  installFolder({ data, bundled: [] }, dir, runner, false, () => {});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data, 'plugins', 'plugin-test.aiserver', 'manifest.json'), 'utf8')).requires, manifest.requires);

  const all = aic('plugin', 'mcp', 'test.aiserver');
  assert.equal(all.status, 0, all.stderr);
  for (const title of ['Claude Code:', 'Claude Desktop (settings file', 'Codex:', 'Gemini CLI:']) assert.ok(all.stdout.includes(title), title);
  assert.match(all.stdout, /test-echo \(Echo for the AI\): the AI sees the tools echo_ai/);
  assert.ok(all.stdout.includes(`The chat app runs: node ${fixture}`));
  assert.match(all.stdout, /To register it, run aic plugin mcp test\.aiserver --client <claude-code\|claude-desktop\|codex\|gemini-cli>/);

  const expected: Record<string, RegExp> = {
    'claude-code': /claude mcp add --scope user test-echo -- node \S+ai-server\.mjs/,
    codex: /codex mcp add test-echo -- node \S+ai-server\.mjs/,
    'gemini-cli': /gemini mcp add --scope user test-echo node -- \S+ai-server\.mjs/,
    'claude-desktop': /"test-echo": \{\s+"command": "node",\s+"args": \[\s+"\S+ai-server\.mjs"/,
  };
  for (const client of CLIENTS) {
    const printed = aic('plugin', 'mcp', 'test.aiserver', '--client', client, '--print');
    assert.equal(printed.status, 0, printed.stderr);
    assert.match(printed.stdout, expected[client], client);
    for (const other of CLIENTS.filter((c) => c !== client)) assert.doesNotMatch(printed.stdout, expected[other], `${client} 에 ${other} 가 없다`);
    assert.ok(printed.stdout.includes(`run aic plugin mcp test.aiserver --client ${client}.`));
  }

  const unknown = aic('plugin', 'mcp', 'test.nothere');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Plugin test\.nothere is not on this computer .*aic plugin install test\.nothere/);
  const noAi = aic('plugin', 'mcp', 'aic.story');
  assert.equal(noAi.status, 1);
  assert.match(noAi.stderr, /^aic\.story \S+ does not declare an MCP server for the AI \(requires\.external\[\]\.ai\), so there is nothing to register\./);
  const badClient = aic('plugin', 'mcp', 'test.aiserver', '--client', 'cursor');
  assert.equal(badClient.status, 2);
  assert.match(badClient.stderr, /--client must be one of claude-code, claude-desktop, codex, gemini-cli/);
  assert.equal(aic('plugin', 'mcp').status, 2);

  // 터미널이 아니면 묻지 못하므로 등록하지 않는다
  const config = path.join(tmp(), 'claude_desktop_config.json');
  const unasked = aic('plugin', 'mcp', 'test.aiserver', '--client', 'claude-desktop', '--config', config);
  assert.equal(unasked.status, 0, unasked.stderr);
  assert.match(unasked.stdout, /Register test-echo in Claude Desktop\? .* Cannot ask, so nothing was done\. To do it, add --yes\./);
  assert.match(unasked.stdout, /Nothing was registered\./);
  assert.equal(fs.existsSync(config), false);

  // --yes 면 등록 전에 대화창이 켤 명령을 보이고 등록한다
  const registered = aic('plugin', 'mcp', 'test.aiserver', '--client', 'claude-desktop', '--config', config, '--yes');
  assert.equal(registered.status, 0, registered.stderr);
  assert.ok(registered.stdout.indexOf(`The chat app runs: node ${fixture}`) < registered.stdout.indexOf('Added test-echo to the Claude Desktop settings'), registered.stdout);
  const entry = JSON.parse(fs.readFileSync(config, 'utf8')).mcpServers['test-echo'] as { command: string; args: string[] };
  assert.deepEqual(entry, { command: 'node', args: [fixture] });

  // 대화창이 하듯 그 항목대로 서버를 띄워 도구를 읽는다
  const client = new Client({ name: 'plugin-mcp-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args, stderr: 'ignore' }));
  try {
    assert.deepEqual((await client.listTools()).tools.map((t) => t.name), manifest.requires.external[0].ai.tools);
    const echoed = (await client.callTool({ name: 'echo_ai', arguments: { text: 'hello' } })) as { content: { text: string }[] };
    assert.equal(echoed.content[0].text, 'hello');
  } finally {
    await client.close();
  }
});
