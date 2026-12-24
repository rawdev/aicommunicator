// AI 앱의 새 대화 열기(new-chat.md)의 앱 찾기, 등록 확인, 등록하기. 앱을 열지 않고, 이 컴퓨터의 실제 설정 파일도 읽지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findApps, isRegistered, launchHooks, registerClient, type LaunchEnv } from './launch-apps.ts';
import { layout } from './paths.ts';

const l = layout(path.dirname(fileURLToPath(import.meta.url)));
const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aic launch 앱 ')));
const gone = (dir: string) => fs.rmSync(dir, { recursive: true, force: true });

/** 앱과 명령이 있는 컴퓨터를 흉내 낸다. */
function computer(home: string, o: { apps?: string[]; commands?: string[]; platform?: NodeJS.Platform } = {}): LaunchEnv & { ran: Array<{ args: string[]; env?: NodeJS.ProcessEnv }> } {
  const ran: Array<{ args: string[]; env?: NodeJS.ProcessEnv }> = [];
  const has = (c: string) => (o.commands ?? []).includes(c);
  return {
    platform: o.platform ?? 'win32',
    env: { APPDATA: path.join(home, 'roaming'), LOCALAPPDATA: path.join(home, 'local'), Path: 'C:\\bin' },
    home,
    which: (c) => (has(c) ? `C:\\bin\\${c}.exe` : null),
    codex: () => (has('codex') ? { command: 'C:\\bin\\codex.exe', args: [], from: '' } : has('codex-app') ? { command: path.join(home, 'app', 'codex.exe'), args: [], from: '' } : { command: 'codex', args: [], from: '', hint: 'none' }),
    exists: (f) => (o.apps ?? []).some((a) => f.replaceAll('\\', '/').endsWith(`/${a}`)),
    run: async (file, args, ro) => {
      ran.push({ args: [file, ...args], ...(ro?.env ? { env: ro.env } : {}) });
      const m = /HKCR\\(.+)$/.exec(args[1] ?? '');
      return { code: m && !(o.apps ?? []).includes(m[1]) ? 1 : 0, out: '' };
    },
    ran,
  };
}

test('등록은 설정 파일의 aic 항목으로 본다. 읽지 못하는 파일은 등록하지 않은 것이다', () => {
  const home = temp();
  try {
    const e = computer(home);
    const file = { 'claude-code': path.join(home, '.claude.json'), codex: path.join(home, '.codex', 'config.toml') } as const;
    for (const f of Object.values(file)) fs.mkdirSync(path.dirname(f), { recursive: true });
    for (const c of ['claude-code', 'codex'] as const) assert.equal(isRegistered(c, e), false, c);
    fs.writeFileSync(file['claude-code'], '\uFEFF{"mcpServers":{"aic":{}},"projects":{}}');
    fs.writeFileSync(file.codex, 'model = "x"\n# [mcp_servers.aic]\n[mcp_servers.aic2]\ncommand = "x"\n');
    assert.deepEqual([isRegistered('claude-code', e), isRegistered('codex', e)], [true, false]);
    fs.writeFileSync(file['claude-code'], '{broken');
    fs.writeFileSync(file.codex, '[a]\r\n[mcp_servers.aic]\r\ncommand = "x"\r\n');
    assert.deepEqual([isRegistered('claude-code', e), isRegistered('codex', e)], [false, true]);
    assert.equal(isRegistered('codex', { ...e, env: { CODEX_HOME: path.join(home, 'none') } }), false);
  } finally {
    gone(home);
  }
});

test('앱과 등록에 따라 새 대화를 여는 방법을 정한다', async () => {
  const home = temp();
  try {
    const none = await findApps(computer(home));
    assert.deepEqual(none, { claude: { installed: false, registered: false, route: null }, chatgpt: { installed: false, registered: false, route: null } });
    // 명령만 있으면 등록할 수 있지만 앱을 열 수는 없다
    assert.deepEqual((await findApps(computer(home, { commands: ['claude', 'codex'] }))).chatgpt, { installed: true, registered: false, route: null });
    assert.equal((await findApps(computer(home, { commands: ['claude'], apps: ['claude-cli'] }))).claude.route, 'claude-cli');
    const desktop = path.join(home, 'roaming', 'Claude', 'claude_desktop_config.json');
    fs.mkdirSync(path.dirname(desktop), { recursive: true });
    fs.writeFileSync(desktop, '{"mcpServers":{"aic":{}}}');
    // Claude Desktop 에만 등록했으면 연결하지 않은 것이다. 그 앱의 일반 대화는 토론에 참가하지 못한다
    assert.deepEqual((await findApps(computer(home, { apps: ['claude'] }))).claude, { installed: true, registered: false, route: 'claude-code' });
    fs.writeFileSync(path.join(home, '.claude.json'), '{"mcpServers":{"aic":{}}}');
    assert.equal((await findApps(computer(home, { apps: ['claude', 'claude-cli'], commands: ['claude'] }))).claude.route, 'claude-code');
    assert.equal((await findApps(computer(home, { platform: 'darwin', apps: ['Codex.app'] }))).chatgpt.route, 'codex');
  } finally {
    gone(home);
  }
});

test('연결하기는 aic setup 을 부른다. 데스크톱 앱에만 있는 codex 는 그 폴더를 PATH 에 더한다', async () => {
  const home = temp();
  try {
    const desktopOnly = computer(home, { apps: ['claude', 'codex'], commands: ['codex-app'] });
    assert.deepEqual([registerClient('claude'), registerClient('chatgpt')], ['claude-code', 'codex']);
    const hooks = launchHooks({ layout: l, data: home, port: () => 4999, env: desktopOnly });
    assert.deepEqual(await hooks.register('chatgpt'), { ok: true, output: '' });
    assert.deepEqual(desktopOnly.ran[0].args, [process.execPath, ...l.nodeArgs, 'setup', 'codex', '--port', '4999', '--data', home]);
    assert.equal(desktopOnly.ran[0].env!.Path, `${path.join(home, 'app')}${path.delimiter}C:\\bin`);
    assert.equal(hooks.open, undefined);
  } finally {
    gone(home);
  }
});
