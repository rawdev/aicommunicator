// aic 명령의 시험(035 10절). 데이터 폴더, 대화창 등록, 플러그인 폴더 두 곳, 소스로 켠 aic 의 start, status, bridge, stop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { PluginRunner } from '../../core/src/index.ts';
import { loadPluginDirs } from '../../core/src/start.ts';
import { coreLogFor, GUIDE_CLIENTS } from '../../core/src/host/start-guide.ts';
import { register, runningCore, setupCommand, startGuideLines, startHere } from './app.ts';
import { defaultDataDir, layout, type Layout } from './paths.ts';
import { notDelivered } from './bridge.ts';
import { readRun } from './run.ts';
import { CLIENTS, desktopConfigPath, mergeDesktopConfig, setup, type RunResult, type SetupEnv, type SetupInput } from './setup.ts';
import { choose } from '../../../tests/e2e/start-helper.ts';

// 이 시험이 켜는 코어는 AI 의 start_work 에 사람의 화면을 실제 브라우저로 열지 않는다. 열면 시험을 돌릴 때마다 사람의 브라우저에 임시 코어의 화면이 뜬다(rawdev 2026-11-29)
process.env.AIC_NO_BROWSER = '1';
// 일반 CLI 시험은 설치된 사용자의 Codex 서버를 시작하지 않는다. 서버 기동은 codex-server.test.ts에서 격리해 본다.
process.env.AIC_NO_CODEX_SERVER = '1';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aic-cli-'));
const readKeysOf = (data: string) => JSON.parse(fs.readFileSync(path.join(data, 'keys.json'), 'utf8')) as { human: string; ai: string };

test('기본 데이터 폴더는 운영체제마다 사용자 폴더 아래다', () => {
  // Windows(2026-12-08): AIC_HOME, 있는 %USERPROFILE%\.aic, 있는 옛 폴더 %LOCALAPPDATA%\aic, 둘 다 없으면 %USERPROFILE%\.aic 차례다.
  // Store 판 앱이 AppData 아래를 사본으로 갈라 놓아서 AppData 밖으로 옮겼고, 옛 폴더를 쓰던 사람은 그대로 옛 폴더를 쓴다
  const local = 'C:\\Users\\a\\AppData\\Local';
  const dot = 'C:\\Users\\a\\.aic';
  const legacy = 'C:\\Users\\a\\AppData\\Local\\aic';
  const only = (...dirs: string[]) => (dir: string) => dirs.includes(dir);
  assert.equal(defaultDataDir('win32', { AIC_HOME: 'D:\\aic-data', LOCALAPPDATA: local }, 'C:\\Users\\a', only(dot, legacy)), 'D:\\aic-data', 'AIC_HOME 이 먼저다');
  assert.equal(defaultDataDir('win32', { LOCALAPPDATA: local }, 'C:\\Users\\a', only(dot, legacy)), dot, '둘 다 있으면 .aic 다');
  assert.equal(defaultDataDir('win32', { LOCALAPPDATA: local }, 'C:\\Users\\a', only(dot)), dot);
  assert.equal(defaultDataDir('win32', { LOCALAPPDATA: local }, 'C:\\Users\\a', only(legacy)), legacy, '옛 폴더만 있으면 옛 폴더다(말없이 사라진 것처럼 보이지 않게)');
  assert.equal(defaultDataDir('win32', {}, 'C:\\Users\\a', only(legacy)), legacy, 'LOCALAPPDATA 가 없으면 사용자 폴더의 AppData\\Local 이다');
  assert.equal(defaultDataDir('win32', { LOCALAPPDATA: local }, 'C:\\Users\\a', only()), dot, '둘 다 없으면 .aic 다');
  assert.equal(defaultDataDir('darwin', {}, '/Users/a', only('/Users/a/AppData/Local/aic')), '/Users/a/.aic', 'Windows 밖에서는 옛 폴더를 보지 않는다');
  assert.equal(defaultDataDir('darwin', {}, '/Users/a'), '/Users/a/.aic');
  assert.equal(defaultDataDir('linux', {}, '/home/a'), '/home/a/.aic');
  assert.equal(defaultDataDir('linux', { XDG_DATA_HOME: '/home/a/.local/share' }, '/home/a'), '/home/a/.local/share/aic');
  assert.equal(defaultDataDir('darwin', { AIC_HOME: '/srv/aic' }, '/Users/a'), '/srv/aic');
});

const BRIDGE = { command: '/usr/bin/node', args: ['/opt/aic/bin/aic.js', 'bridge'] };
const input = (over: Partial<SetupInput> = {}): SetupInput => ({ client: 'claude-desktop', bridge: BRIDGE, ...over });

function fakeEnv(found: Record<string, string | null>, results: Record<string, RunResult> = {}) {
  const calls: { file: string; args: string[] }[] = [];
  const lines: string[] = [];
  const env: SetupEnv = {
    platform: 'linux',
    env: {},
    home: '/home/a',
    cwd: '/work',
    which: (c) => found[c] ?? null,
    run: (file, args) => {
      calls.push({ file, args });
      return results[args.slice(0, 2).join(' ')] ?? { status: 0, stdout: '', stderr: '' };
    },
    log: (l) => lines.push(l),
  };
  return { env, calls, lines };
}

test('Claude Desktop 설정: 다른 서버와 다른 칸은 그대로 두고 aic 만 더하거나 바꾼다', () => {
  const before = JSON.stringify({ mcpServers: { other: { command: 'x', args: ['1'], env: { A: '1' } }, aic: { command: 'old', args: [] } }, globalShortcut: 'Ctrl+Space' });
  const after = JSON.parse(mergeDesktopConfig(before, BRIDGE));
  assert.deepEqual(after, { mcpServers: { other: { command: 'x', args: ['1'], env: { A: '1' } }, aic: BRIDGE }, globalShortcut: 'Ctrl+Space' });
  assert.deepEqual(JSON.parse(mergeDesktopConfig(null, BRIDGE)), { mcpServers: { aic: BRIDGE } });
  assert.deepEqual(JSON.parse(mergeDesktopConfig('', BRIDGE)), { mcpServers: { aic: BRIDGE } });
  assert.deepEqual(JSON.parse(mergeDesktopConfig('\uFEFF{"x":1}', BRIDGE)), { x: 1, mcpServers: { aic: BRIDGE } });
  assert.throws(() => mergeDesktopConfig('{ 고장', BRIDGE));
  assert.throws(() => mergeDesktopConfig('[]', BRIDGE), /is not a JSON object/);
  assert.throws(() => mergeDesktopConfig('{"mcpServers":[]}', BRIDGE), /mcpServers/);
});

test('setup claude-desktop 은 파일 형식대로 aic bridge 항목을 쓰고 원래 파일을 남긴다', () => {
  const dir = tmp();
  const file = path.join(dir, 'claude_desktop_config.json');
  const original = `${JSON.stringify({ mcpServers: { other: { command: 'x', args: [] } }, theme: 'dark' }, null, 2)}\n`;
  fs.writeFileSync(file, original);
  const { env } = fakeEnv({});
  assert.deepEqual(setup(input({ config: file }), env), { outcome: 'registered', file });
  const written = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(written.mcpServers.aic, { command: '/usr/bin/node', args: ['/opt/aic/bin/aic.js', 'bridge'] });
  assert.deepEqual(written.mcpServers.other, { command: 'x', args: [] });
  assert.equal(written.theme, 'dark');
  assert.equal(fs.readFileSync(`${file}.aic-bak`, 'utf8'), original);
  // 키는 설정 파일에 들어가지 않는다(035 11절 3번).
  assert.ok(!fs.readFileSync(file, 'utf8').includes('k'.repeat(64)));
  // 두 번 불러도 aic 항목은 하나다.
  setup(input({ config: file }), env);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers), ['other', 'aic']);

  // JSON 이 아닌 파일은 고치지 않는다.
  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(broken, '{ "mcpServers": ');
  assert.throws(() => setup(input({ config: broken }), env), /so it was not changed/);
  assert.equal(fs.readFileSync(broken, 'utf8'), '{ "mcpServers": ');

  // 파일이 없으면 폴더째 만든다.
  const fresh = path.join(dir, 'new', 'claude_desktop_config.json');
  setup(input({ config: fresh }), env);
  assert.deepEqual(JSON.parse(fs.readFileSync(fresh, 'utf8')), { mcpServers: { aic: BRIDGE } });
});

test('Claude Desktop 설정 파일의 위치', () => {
  assert.equal(desktopConfigPath('darwin', {}, '/Users/a'), '/Users/a/Library/Application Support/Claude/claude_desktop_config.json');
  assert.equal(desktopConfigPath('linux', {}, '/home/a'), null);
  const dir = tmp();
  const appData = path.join(dir, 'Roaming');
  const local = path.join(dir, 'Local');
  const standard = path.win32.join(appData, 'Claude', 'claude_desktop_config.json');
  assert.equal(desktopConfigPath('win32', { APPDATA: appData, LOCALAPPDATA: local }, dir), standard);
  // Store 로 설치한 Claude 의 파일만 있으면 그쪽을 쓴다.
  const store = path.join(local, 'Packages', 'Claude_abc', 'LocalCache', 'Roaming', 'Claude');
  fs.mkdirSync(store, { recursive: true });
  fs.writeFileSync(path.join(store, 'claude_desktop_config.json'), '{}');
  assert.equal(desktopConfigPath('win32', { APPDATA: appData, LOCALAPPDATA: local }, dir), path.win32.join(store, 'claude_desktop_config.json'));
  // 보통 위치에 파일이 있으면 그쪽이 먼저다.
  fs.mkdirSync(path.dirname(standard), { recursive: true });
  fs.writeFileSync(standard, '{}');
  assert.equal(desktopConfigPath('win32', { APPDATA: appData, LOCALAPPDATA: local }, dir), standard);
  // Linux 는 넣을 내용을 출력하고 멈춘다.
  const { env, lines } = fakeEnv({});
  assert.deepEqual(setup(input(), env), { outcome: 'manual' });
  assert.ok(lines.some((l) => l.includes('"bridge"')));
});

test('setup claude-code 는 같은 범위에서 지운 뒤 aic bridge 를 표준 입출력 서버로 더한다', () => {
  const { env, calls, lines } = fakeEnv({ claude: '/bin/claude' });
  assert.deepEqual(setup(input({ client: 'claude-code' }), env), { outcome: 'registered' });
  assert.deepEqual(calls, [
    { file: '/bin/claude', args: ['mcp', 'remove', '--scope', 'user', 'aic'] },
    { file: '/bin/claude', args: ['mcp', 'add', '--scope', 'user', 'aic', '--', '/usr/bin/node', '/opt/aic/bin/aic.js', 'bridge'] },
  ]);
  assert.ok(lines.every((l) => !/Bearer|http:/.test(l)), '주소와 키는 대화창 설정에 적지 않는다');

  const local = fakeEnv({ claude: '/bin/claude' });
  setup(input({ client: 'claude-code', scope: 'local' }), local.env);
  assert.deepEqual(local.calls[1].args.slice(2, 4), ['--scope', 'local']);

  const failing = fakeEnv({ claude: '/bin/claude' }, { 'mcp add': { status: 1, stdout: '', stderr: '거절' } });
  assert.throws(() => setup(input({ client: 'claude-code' }), failing.env), /claude mcp add failed \(exit code \d+\)[\s\S]*거절/);

  const missing = fakeEnv({});
  assert.deepEqual(setup(input({ client: 'claude-code' }), missing.env), { outcome: 'manual' });
  assert.equal(missing.calls.length, 0);
  assert.ok(missing.lines.includes('claude mcp add --scope user aic -- /usr/bin/node /opt/aic/bin/aic.js bridge'));
});

test('setup codex 는 aic bridge 를 표준 입출력 서버로 더한다', () => {
  const { env, calls } = fakeEnv({ codex: '/bin/codex' });
  assert.deepEqual(setup(input({ client: 'codex' }), env), { outcome: 'registered' });
  assert.deepEqual(calls[1], { file: '/bin/codex', args: ['mcp', 'add', 'aic', '--', '/usr/bin/node', '/opt/aic/bin/aic.js', 'bridge'] });
  const missing = fakeEnv({});
  setup(input({ client: 'codex', bridge: { command: 'C:\\node\\node.exe', args: ['C:\\aic\\aic.js', 'bridge'] } }), missing.env);
  assert.ok(missing.lines.includes("[mcp_servers.aic]\ncommand = 'C:\\node\\node.exe'\nargs = ['C:\\aic\\aic.js', 'bridge']"));
});

test('setup gemini-cli 는 user 범위에 aic bridge 를 표준 입출력 서버로 더한다', () => {
  const { env, calls } = fakeEnv({ gemini: '/bin/gemini' });
  assert.deepEqual(setup(input({ client: 'gemini-cli' }), env), { outcome: 'registered' });
  assert.deepEqual(calls[0].args, ['mcp', 'remove', '--scope', 'user', 'aic']);
  assert.deepEqual(calls[1].args, ['mcp', 'add', '--scope', 'user', 'aic', '/usr/bin/node', '--', '/opt/aic/bin/aic.js', 'bridge']);
  const missing = fakeEnv({});
  setup(input({ client: 'gemini-cli' }), missing.env);
  assert.ok(missing.lines.some((l) => l.includes('"command": "/usr/bin/node"') && l.includes('"bridge"')));
});

test('플러그인 폴더 두 곳: 없는 폴더는 건너뛰고, 폴더 사이에 같은 id 가 있으면 높은 버전을 올리며, 계약과 의존이 맞지 않으면 건너뛴다(036 7절)', async () => {
  const runner = await PluginRunner.create();
  const packages = path.join(repo, 'packages');
  const both = loadPluginDirs(runner, [packages, path.join(tmp(), 'plugins')]);
  assert.deepEqual([...both.plugins.keys()].sort(), ['aic.agent', 'aic.animation', 'aic.camera', 'aic.code-viewer', 'aic.discussion', 'aic.flowchart', 'aic.html-design', 'aic.html-slides', 'aic.log', 'aic.markdown', 'aic.mindmap', 'aic.note', 'aic.plan', 'aic.png', 'aic.process-log', 'aic.sfx', 'aic.story', 'aic.svg', 'aic.table', 'aic.tree', 'aic.video']);

  /** plugin-story 를 extra 에 복사하고 manifest 를 고친다. */
  const story = JSON.parse(fs.readFileSync(path.join(packages, 'plugin-story', 'manifest.json'), 'utf8'));
  const copy = (dir: string, name: string, change: Record<string, unknown>) => {
    const to = path.join(dir, name);
    fs.mkdirSync(path.join(to, 'dist'), { recursive: true });
    fs.copyFileSync(path.join(packages, 'plugin-story', story.logic), path.join(to, story.logic));
    fs.writeFileSync(path.join(to, 'manifest.json'), JSON.stringify({ ...story, ...change }));
  };

  // 같은 버전이면 설치 패키지(앞 폴더)의 것을 올린다
  const same = tmp();
  copy(same, 'plugin-story', {});
  const r1 = loadPluginDirs(runner, [packages, same], same);
  assert.equal(r1.plugins.get('aic.story')!.origin, 'bundled');
  assert.ok(r1.skipped.some((l) => l.startsWith(`Not using plugin aic.story ${story.version} `)));

  // 높은 버전이면 설치한 것을 올린다. 이 코어와 계약이 맞지 않는 높은 버전은 건너뛰고 함께 든 낮은 버전을 쓴다
  const newer = tmp();
  copy(newer, 'plugin-story', { version: '9.0.0' });
  const r2 = loadPluginDirs(runner, [packages, newer], newer);
  assert.equal(r2.plugins.get('aic.story')!.manifest.version, '9.0.0');
  assert.equal(r2.plugins.get('aic.story')!.origin, 'installed');
  const wrongProtocol = tmp();
  copy(wrongProtocol, 'plugin-story', { version: '9.0.0', protocol: '0.99' });
  const r3 = loadPluginDirs(runner, [packages, wrongProtocol], wrongProtocol);
  assert.equal(r3.plugins.get('aic.story')!.manifest.version, story.version);
  assert.ok(r3.skipped.some((l) => l.includes('core contract version 0.99')));

  // 의존이 없거나 맞지 않으면 건너뛰고, 건너뛴 것에 기대는 것도 건너뛴다
  const deps = tmp();
  copy(deps, 'plugin-a', { id: 'test.aa', dependencies: { 'test.bb': '^1.0.0' } });
  copy(deps, 'plugin-b', { id: 'test.bb', version: '1.2.0', dependencies: { 'aic.story': '>=99.0.0' } });
  copy(deps, 'plugin-c', { id: 'test.cc', dependencies: { 'aic.story': `^${story.version}` } });
  const r4 = loadPluginDirs(runner, [packages, deps], deps);
  assert.equal(r4.plugins.has('test.bb'), false);
  assert.equal(r4.plugins.has('test.aa'), false, 'test.bb 를 건너뛰었으므로 test.aa 도 건너뛴다');
  assert.equal(r4.plugins.has('test.cc'), true);
  assert.ok(r4.skipped.some((l) => l.startsWith('Skipped plugin test.aa') && l.includes('it needs test.bb ^1.0.0')));

  // 한 폴더 안에 같은 id 가 둘이면 지금처럼 켜지 않는다
  const twice = tmp();
  copy(twice, 'plugin-one', { id: 'test.same' });
  copy(twice, 'plugin-two', { id: 'test.same' });
  assert.throws(() => loadPluginDirs(runner, [packages, twice]), /Package id test\.same appears twice/);
});

test('AI 에게 처음 할 말(032 25.1절): 화면의 대화창 목록은 aic setup 이 받는 것과 같고, 등록 명령은 기본값과 다른 포트와 데이터 폴더만 붙인다', () => {
  assert.deepEqual(GUIDE_CLIENTS.map((c) => c.id), [...CLIENTS]);
  const l = layout(here);
  const installed: Layout = { ...l, mode: 'installed', root: path.join(os.tmpdir(), 'lib', 'node_modules', 'aicommunicator') };
  assert.equal(setupCommand(installed, 'claude-code', 4320, defaultDataDir()), 'aic setup claude-code');
  assert.equal(setupCommand(installed, 'claude-desktop', 0, defaultDataDir()), 'aic setup claude-desktop', '포트 0 은 실제 포트를 몰라 붙이지 않는다');
  assert.equal(setupCommand(installed, 'codex', 4400, 'C:\\Users\\a b\\aic'), `aic setup codex --port 4400 --data ${JSON.stringify(path.resolve('C:\\Users\\a b\\aic').replace(/\\/g, '/'))}`);
  // npx 로 부른 aic 와 저장소에서 켠 aic 는 PATH 에 없으므로 node 와 파일 경로를 그대로 적는다
  const npx: Layout = { ...installed, root: path.join(os.tmpdir(), '_npx', 'abc', 'node_modules', 'aicommunicator') };
  assert.ok(setupCommand(npx, 'codex', 4320, defaultDataDir()).endsWith(' setup codex'));
  const source = setupCommand(l, 'gemini-cli', 4320, defaultDataDir());
  assert.ok(source.startsWith(process.execPath.includes(' ') ? `"${process.execPath.replace(/\\/g, '/')}"` : process.execPath.replace(/\\/g, '/')), source);
  assert.ok(source.endsWith(' setup gemini-cli'), source);
  // aic start 가 적는 글(032 35절): AI 대화창에서 말하면 시작한다는 한 줄과, AI 가 시작하지 않을 때 보낼 한 줄
  const lines = startGuideLines(installed, 4400, defaultDataDir());
  assert.match(lines[0], /^In the AI chat you registered with aic setup, ask the AI to work with AIC\. The AI opens the screen and starts\./);
  assert.deepEqual(lines.slice(1), ['  Please start working in AIC. Call start_work of the aic MCP server first.']);
});

test('없앤 aic app 은 모르는 명령이고 도움말에 없다(2026-12-25)', () => {
  const run = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', path.join(here, 'aic.ts'), ...args], { cwd: repo, encoding: 'utf8' });
  for (const args of [['app'], ['app', 'install'], ['app', 'remove']]) {
    const r = run(...args);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /Unknown command: app\n/);
  }
  assert.doesNotMatch(run('--help').stdout, /aic app\b|manager window/);
});

test('소스로 켠 aic: start --background, status, bridge 로 describe_document 와 list_plugins, export-sample, stop', { timeout: 120_000 }, async () => {
  const data = tmp();
  const l = layout(here);
  assert.equal(l.mode, 'source');
  const aic = (...args: string[]) => spawnSync(process.execPath, [...l.nodeArgs, ...args], { encoding: 'utf8', cwd: os.tmpdir() });

  const started = aic('start', '--background', '--port', '0', '--data', data);
  assert.equal(started.status, 0, started.stderr);
  assert.match(started.stdout, /Screen: http:\/\/127\.0\.0\.1:\d+\/#key=[0-9a-f]{64}/);
  const run = readRun(data);
  assert.ok(run && run.port > 0);
  // AI 대화창에서 말하면 시작한다는 안내와 AI 에게 보낼 한 줄을 적는다(032 35절)
  assert.match(started.stdout, /\nIn the AI chat you registered with aic setup, ask the AI to work with AIC\. The AI opens the screen and starts\./);
  assert.match(started.stdout, /\n {2}Please start working in AIC\. Call start_work of the aic MCP server first\./);
  assert.ok(!started.stdout.includes(readKeysOf(data).ai), 'AI 키는 적지 않는다');
  try {
    const st = JSON.parse(aic('status', '--json', '--data', data).stdout);
    assert.equal(st.running, true);
    assert.deepEqual(st.plugins.map((p: { id: string }) => p.id).sort(), ['aic.agent', 'aic.animation', 'aic.camera', 'aic.code-viewer', 'aic.discussion', 'aic.flowchart', 'aic.html-design', 'aic.html-slides', 'aic.log', 'aic.markdown', 'aic.mindmap', 'aic.note', 'aic.plan', 'aic.png', 'aic.process-log', 'aic.sfx', 'aic.story', 'aic.svg', 'aic.table', 'aic.tree', 'aic.video']);

    // 대화창이 하듯 bridge 를 띄운다. 키는 데이터 폴더에서 읽는다.
    const client = new Client({ name: 'cli-test', version: '0' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [...l.nodeArgs, 'bridge', '--data', data], env: { ...process.env, AIC_KEY: '' } as Record<string, string>, cwd: os.tmpdir(), stderr: 'pipe' }));
    try {
      const names = (await client.listTools()).tools.map((t) => t.name);
      assert.ok(names.includes('describe_document'));
      const created = (await client.callTool({ name: 'create_document', arguments: { title: '설치 시험', plugin: 'aic.story' } })) as { isError?: boolean; content: { text: string }[] };
      assert.ok(!created.isError, created.content[0]?.text);
      // create_document 는 시작할 작업을 연다. 사람이 화면의 선택창에서 고른 것처럼 사람 키로 고른다(032 2.4절 5번)
      const keys = JSON.parse(fs.readFileSync(path.join(data, 'keys.json'), 'utf8')) as { human: string };
      const chosen = await choose(`http://127.0.0.1:${run!.port}`, keys.human, JSON.parse(created.content[0].text) as Record<string, unknown>);
      assert.equal(chosen.status, 'created', JSON.stringify(chosen));
      const r = (await client.callTool({ name: 'describe_document', arguments: {} })) as { content: { text: string }[]; isError?: boolean };
      assert.ok(!r.isError, r.content[0]?.text);
      const described = JSON.parse(r.content[0].text) as { guides: { package: string }[] };
      assert.deepEqual(described.guides.map((g) => g.package), ['aic.story'], '이 작업에 있는 화면의 쓰는 법만 있다(037 4절)');
      // 설치된 플러그인 전체는 list_plugins 에 있다(037 2절)
      const listed = (await client.callTool({ name: 'list_plugins', arguments: {} })) as { content: { text: string }[] };
      const plugins = (JSON.parse(listed.content[0].text) as { plugins: { package: string }[] }).plugins;
      assert.deepEqual(plugins.map((p) => p.package).sort(), st.plugins.map((p: { id: string }) => p.id).sort());
      const made = chosen;
      const applied = (await client.callTool({
        name: 'apply_operation',
        arguments: { request_id: 'cli-1', base_revision: made.revision, steps: [{ op: 'node.add', input: { name: '철수', kind: '인물' } }], human_words: '철수를 적어 줘' },
      })) as { content: { text: string }[] };
      assert.equal(JSON.parse(applied.content[0].text).ok, true, applied.content[0].text);

      // 예제 내보내기(037 5.2절): 켜진 코어의 호스트 API 를 사람 키로 불러 파일로 쓴다
      const out = path.join(data, 'samples', 'first.json');
      const exported = aic('export-sample', made.documentId, '--out', out, '--data', data);
      assert.equal(exported.status, 0, exported.stderr);
      assert.match(exported.stdout, /Exported the sample: .*first\.json \(2 revision\(s\), [\d,]+ characters, plugins aic\.story /);
      const text = fs.readFileSync(out, 'utf8');
      const sample = JSON.parse(text);
      assert.equal(sample.format, 'aic-sample/1');
      assert.equal(sample.title, '설치 시험');
      assert.deepEqual(sample.revisions.map((x: { who: string }) => x.who), ['AI', 'AI']);
      assert.deepEqual(sample.revisions[1].cause.humanWords, [{ text: '철수를 적어 줘', source: 'relayed_by_ai' }]);
      assert.ok(!text.includes('cli-test'), 'AI 프로그램의 이름(도구)은 넣지 않는다');
      const noDoc = aic('export-sample', '--out', out, '--data', data);
      assert.equal(noDoc.status, 2);
      assert.match(noDoc.stderr, /Give the id of the work to export/);
      const noOut = aic('export-sample', made.documentId, '--data', data);
      assert.equal(noOut.status, 2);
      assert.match(noOut.stderr, /--out <file>/);
      const missing = aic('export-sample', 'doc-none', '--out', path.join(data, 'x.json'), '--data', data);
      assert.equal(missing.status, 1);
      assert.match(missing.stderr, /Could not export the sample: Cannot find work doc-none/);
      assert.equal(fs.existsSync(path.join(data, 'x.json')), false, '내보내지 못하면 파일을 쓰지 않는다');

      // 저장소 전체 내보내기와 가져오기(032 2.3절 6번). 화면의 [전체 내보내기], [전체 가져오기] 와 같은 호스트 API 를 사람 키로 부른다.
      // --port 로 이 코어를 가리킨다(빼면 기본 포트의 다른 코어에 키를 물어본다)
      const port = String(run.port);
      const whole = path.join(data, 'whole.sqlite');
      const ex = aic('export', '--out', whole, '--data', data, '--port', port);
      assert.equal(ex.status, 0, ex.stderr);
      assert.match(ex.stdout, /Exported: 1 work\(s\) of storage Default to .*whole\.sqlite/);
      assert.equal(fs.readFileSync(whole).subarray(0, 15).toString('latin1'), 'SQLite format 3');
      // 옛 기본 저장소 이름("기본")으로 불러도 기본 저장소다(999 4.2절). 옛 안내를 따르는 사람과 AI 가 쓴다
      const oldName = aic('export', '--storage', '기본', '--out', path.join(data, 'old-name.sqlite'), '--data', data, '--port', port);
      assert.equal(oldName.status, 0, oldName.stderr);
      assert.match(oldName.stdout, /Exported: 1 work\(s\) of storage 기본 to .*old-name\.sqlite/);
      const again = aic('export', '--out', whole, '--data', data, '--port', port);
      assert.equal(again.status, 1);
      assert.match(again.stderr, /already exists\. It is not overwritten/);
      // 작업 id 를 주면 그 작업 하나를 결과물과 함께 내보낸다(032 35절)
      const one = path.join(data, 'one.sqlite');
      const withId = aic('export', made.documentId, '--out', one, '--data', data, '--port', port);
      assert.equal(withId.status, 0, withId.stderr);
      assert.match(withId.stdout, /Exported: work "설치 시험" \(doc-1\) to .*one\.sqlite/);
      assert.equal(fs.readFileSync(one).subarray(0, 15).toString('latin1'), 'SQLite format 3');
      const twoIds = aic('export', made.documentId, 'doc-9', '--out', path.join(data, 'two.sqlite'), '--data', data, '--port', port);
      assert.equal(twoIds.status, 2);
      assert.match(twoIds.stderr, /Give only one work id/);
      const noWork = aic('export', 'doc-none', '--out', path.join(data, 'none.sqlite'), '--data', data, '--port', port);
      assert.equal(noWork.status, 1);
      assert.match(noWork.stderr, /Could not export: Work doc-none is not in this storage/);
      assert.equal(fs.existsSync(path.join(data, 'none.sqlite')), false);
      // 작업 하나짜리 파일도 같은 가져오기로 들어온다
      const oneAsked = aic('import', one, '--data', data, '--port', port);
      assert.match(oneAsked.stdout, /Will add 1 work\(s\) to storage Default\./);
      // 이름이 .zip 으로 끝나면 화면의 작업 내보내기와 같은 zip 묶음이고, 가져오기는 그 묶음도 받는다(rawdev 2026-11-25)
      const zipped = path.join(data, 'one.zip');
      const asZip = aic('export', made.documentId, '--out', zipped, '--data', data, '--port', port);
      assert.equal(asZip.status, 0, asZip.stderr);
      assert.match(asZip.stdout, /Exported: work "설치 시험" \(doc-1\) to .*one\.zip/);
      assert.match(asZip.stdout, /The zip bundle holds the guide file README\.txt, the work file work\.sqlite, and 0 artifact file\(s\) \(outputs\/\)\./);
      assert.equal(fs.readFileSync(zipped).readUInt32LE(0), 0x04034b50, 'zip 의 첫 머리');
      // 큰 파일의 원본(--originals)은 작업 하나를 zip 으로 내보낼 때만 받는다. 큰 파일이 없으면 원본에 대한 줄이 없다
      assert.doesNotMatch(asZip.stdout, /original\(s\) of large files/);
      const badOriginals = aic('export', made.documentId, '--out', path.join(data, 'x.sqlite'), '--originals', '--data', data, '--port', port);
      assert.equal(badOriginals.status, 2);
      assert.match(badOriginals.stderr, /Use --originals only when you export one work as a zip bundle/);
      const withOriginals = aic('export', made.documentId, '--out', path.join(data, 'with.zip'), '--originals', '--data', data, '--port', port);
      assert.equal(withOriginals.status, 0, withOriginals.stderr);
      const zipAsked = aic('import', zipped, '--data', data, '--port', port);
      assert.equal(zipAsked.status, 0, zipAsked.stderr);
      assert.match(zipAsked.stdout, /Will add 1 work\(s\) to storage Default\.\n {2}설치 시험 \(doc-2\)/);
      // 터미널이 아니면 묻지 못하므로 무엇을 할지만 보이고 넣지 않는다
      const asked = aic('import', whole, '--data', data, '--port', port);
      assert.equal(asked.status, 0, asked.stderr);
      assert.match(asked.stdout, /Will add 1 work\(s\) to storage Default\.\n {2}설치 시험 \(doc-2\): renamed to "설치 시험 \(imported\)" because the name was taken, added as doc-2 because id doc-1 already exists/);
      assert.match(asked.stdout, /Cannot ask, so nothing was done/);
      const imported = aic('import', whole, '--data', data, '--port', port, '--yes');
      assert.equal(imported.status, 0, imported.stderr);
      assert.match(imported.stdout, /Added 1 work\(s\) to storage Default/);
      // 다시 내보내면 두 작업물이다. 묻기만 한 앞의 가져오기는 넣지 않았다
      const after = aic('export', '--out', path.join(data, 'after.sqlite'), '--data', data, '--port', port);
      assert.match(after.stdout, /Exported: 2 work\(s\)/, after.stderr);

      // aic start 가 아니라 main.ts 로 켠 코어처럼 run.json 이 없어도, --port 의 코어가 --data 의 키로 답하면 그것에서 받는다(새로 켜지 않는다)
      const runPath = path.join(data, 'run.json');
      const saved = fs.readFileSync(runPath);
      fs.rmSync(runPath);
      try {
        const out2 = path.join(data, 'samples', 'second.json');
        const direct = aic('export-sample', made.documentId, '--out', out2, '--data', data, '--port', String(run.port));
        assert.equal(direct.status, 0, direct.stderr);
        assert.equal(JSON.parse(fs.readFileSync(out2, 'utf8')).title, '설치 시험');
        assert.equal(fs.existsSync(runPath), false, '코어를 새로 켜지 않았다');
      } finally {
        fs.writeFileSync(runPath, saved);
      }
    } finally {
      await client.close();
    }

    // 이미 켜져 있으면 새로 켜지 않는다.
    const again = aic('start', '--data', data);
    assert.equal(again.status, 0);
    assert.match(again.stdout, /Already running/);
  } finally {
    const stopped = aic('stop', '--data', data);
    assert.match(stopped.stdout, /Stopped the core\./);
  }
  assert.equal(JSON.parse(aic('status', '--json', '--data', data).stdout).running, false);
  assert.equal(readRun(data), null);
});

test('뒤에서 켠 코어의 기록(core.log, rawdev 2026-12-04): 줄마다 시각이 있고, 켤 때와 끝날 때(까닭)의 줄이 있으며 키는 없다. start_work 의 core_log 가 그 파일을 가리킨다', { timeout: 120_000 }, async () => {
  const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2} /;
  const data = tmp();
  const l = layout(here);
  const aic = (...args: string[]) => spawnSync(process.execPath, [...l.nodeArgs, ...args], { encoding: 'utf8', cwd: os.tmpdir() });
  const log = path.join(data, 'core.log');
  const started = aic('start', '--background', '--port', '0', '--data', data);
  assert.equal(started.status, 0, started.stderr);
  assert.ok(started.stdout.includes(`\nLog: ${log}\n`), '터미널에 기록 파일의 위치를 적는다');
  const run = readRun(data)!;
  const keys = readKeysOf(data);
  try {
    // AI 가 MCP 로 start_work 를 부르면 core_log 가 그 파일과 끝을 읽는 명령을 준다
    const client = new Client({ name: 'cli-test', version: '0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${run.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${keys.ai}` } } }));
    try {
      const r = (await client.callTool({ name: 'start_work', arguments: { client: 'codex' } })) as { isError?: boolean; content: { text: string }[] };
      assert.ok(!r.isError, r.content[0]?.text);
      assert.deepEqual(JSON.parse(r.content[0].text).core_log, coreLogFor(log));
    } finally {
      await client.close();
    }
  } finally {
    assert.match(aic('stop', '--data', data).stdout, /Stopped the core\./);
  }
  // aic stop 은 코어가 답하지 않을 때까지 기다린다. 프로세스가 끝나며 쓰는 마지막 줄은 조금 뒤일 수 있다
  let text = '';
  for (let i = 0; i < 100 && !/Core stopped: /.test(text); i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    text = fs.readFileSync(log, 'utf8');
  }
  const lines = text.split(/\r?\n/).filter((line) => line !== '');
  for (const line of lines) assert.match(line, STAMP, `시각이 없는 줄: ${line}`);
  const bare = lines.map((line) => line.replace(STAMP, ''));
  const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.match(bare[0], new RegExp(`^Core started: process ${run.pid}, aicommunicator ${literal(run.version)} \\(source\\), port 0, data folder ${literal(data)}$`));
  assert.ok(bare.some((line) => line.startsWith('Plugins: ')), 'app.ts 의 o.log 도 시각을 붙여 적는다');
  assert.ok(bare.some((line) => /^Screen: http:\/\/127\.0\.0\.1:\d+\/#key=<key>$/.test(line)), '화면 주소의 키는 가린다');
  assert.equal(bare.at(-1), 'Core stopped: stop request (aic stop), exit code 0');
  assert.ok(!text.includes(keys.human) && !text.includes(keys.ai), '키는 기록에 없다');
  assert.ok(!bare.includes('Press Ctrl+C to stop.'), '사람에게 하는 안내는 기록에 적지 않는다');
});

test('AppData 아래 데이터 폴더의 사본과 AppData 아래로 등록한 저장소(2026-12-08): 켤 때의 로그와 aic status 에 적고, start_work 는 사본만 data_folder_warning 으로 싣는다. 저장소는 그대로 연다', { timeout: 120_000, skip: process.platform !== 'win32' ? 'Windows 경로의 시험' : false }, async () => {
  // 이 PC 의 실제 %LOCALAPPDATA% 를 건드리지 않게 임시 폴더를 사용자 폴더, LOCALAPPDATA, APPDATA 로 준다. MSIX 로 켠 프로세스가 아니므로
  // 표시 파일은 실제 폴더에 쓰여 "This program itself" 는 없다
  const home = tmp();
  const local = path.join(home, 'AppData', 'Local');
  const roaming = path.join(home, 'AppData', 'Roaming');
  const data = path.join(local, 'aic');
  const copy = path.join(local, 'Packages', 'Claude_test', 'LocalCache', 'Local', 'aic');
  const works = path.join(roaming, 'works');
  for (const dir of [data, copy, works]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(data, 'storages.json'), JSON.stringify({ storages: [{ name: 'Works', kind: 'sqlite', folder: works, prefix: 's1' }], prefixes: {} }));
  const env = { ...process.env, USERPROFILE: home, LOCALAPPDATA: local, APPDATA: roaming, AIC_HOME: '', AIC_KEY: '', AIC_URL: '' };
  const l = layout(here);
  const aic = (...args: string[]) => spawnSync(process.execPath, [...l.nodeArgs, ...args], { encoding: 'utf8', cwd: os.tmpdir(), env });
  const copyLine = `The data folder ${data} is under AppData, and a Microsoft Store app keeps a separate copy of it at ${copy}, so `;
  const storageLine = `The folder ${works} of storage "Works" is under AppData, where chat apps installed from the Microsoft Store can keep a separate copy of it.`;
  const started = aic('start', '--background', '--port', '0', '--data', data);
  assert.equal(started.status, 0, started.stderr);
  const run = readRun(data)!;
  const keys = readKeysOf(data);
  try {
    const log = fs.readFileSync(path.join(data, 'core.log'), 'utf8');
    assert.ok(log.includes(`Warning: ${copyLine}`), log);
    assert.ok(log.includes(`Warning: ${storageLine}`), log);
    assert.ok(!log.includes('This program itself'), '이 프로세스는 사본에 쓰지 않는다');

    const text = aic('status', '--data', data);
    assert.equal(text.status, 0, text.stderr);
    assert.ok(text.stdout.includes(`Warning: ${copyLine}`), text.stdout);
    assert.ok(text.stdout.includes(`Warning: ${storageLine}`), text.stdout);
    const st = JSON.parse(aic('status', '--json', '--data', data).stdout) as { running: boolean; dataFolderWarning?: string; storageFolderWarnings?: string[] };
    assert.equal(st.running, true);
    assert.ok(st.dataFolderWarning?.startsWith(copyLine), st.dataFolderWarning);
    assert.equal(st.storageFolderWarnings?.length, 1);
    assert.ok(st.storageFolderWarnings![0].startsWith(storageLine));

    const client = new Client({ name: 'cli-test', version: '0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${run.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${keys.ai}` } } }));
    try {
      const r = (await client.callTool({ name: 'start_work', arguments: { client: 'other' } })) as { isError?: boolean; content: { text: string }[] };
      assert.ok(!r.isError, r.content[0]?.text);
      const answer = JSON.parse(r.content[0].text) as { data_folder_warning: string; notes?: string[] };
      const warning = answer.data_folder_warning;
      assert.ok(warning.startsWith(copyLine), warning);
      // 그 칸이 있을 때만 할 일이 맨 앞의 notes 에 붙는다(2026-12-10)
      assert.ok(answer.notes?.some((n) => /^data_folder_warning: tell the person once, as it is, and do not move or delete the folders yourself/.test(n)), JSON.stringify(answer.notes));
      assert.ok(!warning.includes('storage "Works"'), '등록한 저장소의 글은 start_work 에 싣지 않는다');
    } finally {
      await client.close();
    }
    // 등록한 저장소는 막지 않고 연다
    const storages = (await (await fetch(`${run.url}/api/storages`, { headers: { Authorization: `Bearer ${keys.human}` } })).json()) as { storages: { name: string; open: boolean }[] };
    assert.equal(storages.storages.find((s) => s.name === 'Works')?.open, true, JSON.stringify(storages));
    assert.deepEqual(fs.readdirSync(data).filter((n) => n.startsWith('.aic-virt-probe-')), [], '표시 파일은 지웠다');
  } finally {
    assert.match(aic('stop', '--data', data).stdout, /Stopped the core\./);
  }
  // 끝나는 코어가 core.log 의 마지막 줄을 조금 뒤에 쓸 수 있어 몇 번 다시 해 본다
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test('aic bridge 는 꺼진 코어를 뒤에서 켜고, 코어가 꺼지거나 다시 켜져도 스스로 다시 붙는다(032 35절)', { timeout: 180_000 }, async () => {
  assert.equal(notDelivered({ code: 404 }), true, '코어가 세션을 모른다');
  assert.equal(notDelivered({ cause: { code: 'ECONNREFUSED' } }), true, '코어가 꺼져 있다');
  assert.equal(notDelivered(new Error('socket hang up')), false, '보내는 도중에 끊긴 것은 다시 보내지 않는다');
  const data = tmp();
  const l = layout(here);
  const aic = (...args: string[]) => spawnSync(process.execPath, [...l.nodeArgs, ...args], { encoding: 'utf8', cwd: os.tmpdir() });
  assert.equal(readRun(data), null, '코어를 켜지 않았다');
  const client = new Client({ name: 'cli-test', version: '0' });
  const call = async (name: string) => (await client.callTool({ name, arguments: {} })) as { isError?: boolean; content: { text: string }[] };
  try {
    // 대화창이 켜지며 bridge 를 부른다. 코어가 꺼져 있으므로 bridge 가 뒤에서 켠다
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [...l.nodeArgs, 'bridge', '--port', '0', '--data', data], env: { ...process.env, AIC_KEY: '', AIC_URL: '' } as Record<string, string>, cwd: os.tmpdir(), stderr: 'pipe' }));
    const first = readRun(data);
    assert.ok(first && first.port > 0, 'bridge 가 코어를 켰다');
    assert.ok(!(await call('list_plugins')).isError);

    // 코어를 끄면 다음 요청에서 bridge 가 다시 켜고 다시 붙는다. 대화창은 다시 연결하지 않는다
    assert.match(aic('stop', '--data', data).stdout, /Stopped the core\./);
    const afterStop = await call('list_plugins');
    assert.ok(!afterStop.isError, afterStop.content[0]?.text);
    const second = readRun(data);
    assert.ok(second && second.pid !== first.pid, '새 코어다');

    // 코어가 같은 포트로 다시 켜지면 예전 세션을 모른다(404). 이때도 다시 붙는다
    assert.match(aic('stop', '--data', data).stdout, /Stopped the core\./);
    const restarted = aic('start', '--background', '--port', String(second.port), '--data', data);
    assert.equal(restarted.status, 0, restarted.stderr);
    const afterRestart = await call('list_plugins');
    assert.ok(!afterRestart.isError, afterRestart.content[0]?.text);
    assert.equal(readRun(data)?.port, second.port);
  } finally {
    await client.close().catch(() => undefined);
    aic('stop', '--data', data);
  }
});

test('startHere 는 코어를 켠 Claude Code 대화의 메시지 소켓과 토큰을 환경에서 지운다. 코어가 띄우는 프로그램이 물려받지 않는다(turn-taking.md 9절 7번)', async () => {
  const names = ['CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN'];
  for (const name of names) process.env[name] = 'test-only';
  const data = tmp();
  try {
    const started = await startHere({ layout: layout(here), port: 0, data, log: () => undefined });
    try {
      const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(Object.keys(process.env).join("\\n"))'], { encoding: 'utf8' });
      assert.equal(child.status, 0);
      for (const name of names) assert.ok(!(name in process.env) && !child.stdout.split('\n').includes(name), name);
    } finally {
      await started.stop();
    }
  } finally {
    for (const name of names) delete process.env[name];
  }
});

test('명령 해석 없이 함수로 부른다: startHere, runningCore, register(실행 파일이나 트레이 앱이 부를 모양, 035 12절)', async () => {
  const data = tmp();
  const l = layout(here);
  const lines: string[] = [];
  const started = await startHere({ layout: l, port: 0, data, log: (line) => lines.push(line) });
  try {
    assert.ok(lines.some((line) => line.startsWith('Plugins: ')));
    assert.deepEqual(started.info.plugins.map((p) => p.id).sort(), ['aic.agent', 'aic.animation', 'aic.camera', 'aic.code-viewer', 'aic.discussion', 'aic.flowchart', 'aic.html-design', 'aic.html-slides', 'aic.log', 'aic.markdown', 'aic.mindmap', 'aic.note', 'aic.plan', 'aic.png', 'aic.process-log', 'aic.sfx', 'aic.story', 'aic.svg', 'aic.table', 'aic.tree', 'aic.video']);
    const running = await runningCore(data);
    assert.equal(running?.info.port, started.info.port);
    assert.equal(running?.screen, started.screen);

    // 켜진 코어가 있으면 그 포트로 등록한다. 대화창 명령은 가짜로 바꿔 넣는다.
    const config = path.join(tmp(), 'claude_desktop_config.json');
    const result = await register({ layout: l, port: 4320, data, client: 'claude-desktop', config, log: () => undefined });
    assert.deepEqual(result, { outcome: 'registered', file: config, running: true });
    const args = JSON.parse(fs.readFileSync(config, 'utf8')).mcpServers.aic.args as string[];
    assert.deepEqual(args.slice(args.indexOf('bridge')), ['bridge', '--port', String(started.info.port), '--data', data]);

    const calls: string[][] = [];
    const viaCode = await register({ layout: l, port: 4320, data, client: 'claude-code', env: { which: () => '/bin/claude', run: (_f, a) => (calls.push(a), { status: 0, stdout: '', stderr: '' }) } });
    assert.equal(viaCode.outcome, 'registered');
    assert.deepEqual(calls[1].slice(calls[1].indexOf('bridge')), ['bridge', '--port', String(started.info.port), '--data', data], 'Claude Code 도 bridge 로 등록한다(032 35절)');
  } finally {
    await started.stop();
  }
  assert.equal(await runningCore(data), null);
  assert.equal(readRun(data), null);

  // 키가 아직 없는 데이터 폴더에서도 등록이 된다. 저장소를 열어 키를 만든다.
  const fresh = tmp();
  const config = path.join(fresh, 'desktop.json');
  const result = await register({ layout: l, port: 4320, data: fresh, client: 'claude-desktop', config });
  assert.equal(result.running, false);
  assert.ok(fs.existsSync(path.join(fresh, 'keys.json')));
});
