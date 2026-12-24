// aic app(start-app.md)의 아이콘, 앱 찾기, 등록 확인, 오류 화면, 관리 창의 다시 켜기. 아이콘은 임시 폴더에만 만들고, 앱과 브라우저는 열지 않는다. 이
// 컴퓨터의 실제 설정 파일도 읽지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { findApps, isRegistered, launchHooks, registerClient, type LaunchEnv } from './launch-apps.ts';
import { DEFAULT_PORT, defaultDataDir, layout } from './paths.ts';
import { appBrowser, appCommand, headlessConsole, icnsOf, icoOf, ICON_MARK, installIcon, linkToLink, linuxEntry, macFiles, openManager, removeIcon, showStartError, withoutKeys } from './start-app.ts';

const exec = promisify(execFile);
const l = layout(path.dirname(fileURLToPath(import.meta.url)));
const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aic start 앱 ')));
const gone = (dir: string) => fs.rmSync(dir, { recursive: true, force: true });

test('아이콘의 명령은 온전한 경로이고, 포트와 데이터 폴더는 기본값과 다를 때만 붙는다', () => {
  const plain = appCommand(l, DEFAULT_PORT, defaultDataDir(), '/n/node');
  assert.deepEqual(plain, ['/n/node', ...l.nodeArgs, 'app']);
  const other = path.resolve('다른 폴더');
  assert.deepEqual(appCommand(l, 4999, other, '/n/node').slice(plain.length), ['--port', '4999', '--data', other]);
});

test('셸의 환경 변수로 정한 데이터 폴더는 아이콘에 적는다. 아이콘으로 켜면 그 변수가 없다', () => {
  const keep = { AIC_HOME: process.env.AIC_HOME, XDG_DATA_HOME: process.env.XDG_DATA_HOME };
  const home = path.resolve('내 aic');
  process.env.AIC_HOME = home;
  process.env.XDG_DATA_HOME = home;
  try {
    assert.equal(defaultDataDir(), home);
    assert.deepEqual(appCommand(l, DEFAULT_PORT, defaultDataDir(), '/n/node').slice(-2), ['--data', home]);
    delete process.env.AIC_HOME;
    assert.deepEqual(appCommand(l, DEFAULT_PORT, defaultDataDir('linux'), '/n/node').at(-2), '--data');
  } finally {
    for (const [k, v] of Object.entries(keep)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('npx 로 부른 aic 는 아이콘을 만들지 않는다', async () => {
  const dir = temp();
  try {
    await assert.rejects(installIcon({ layout: { ...l, root: '/home/x/.npm/_npx/abc/node_modules/aicommunicator' }, port: 4320, data: dir, dir }), /npm i -g aicommunicator/);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    gone(dir);
  }
});

// macOS 와 Linux 는 만든 파일의 내용만 본다. 그 컴퓨터에서 눌러 본 것은 아니다
for (const platform of ['darwin', 'linux'] as const) {
  test(`${platform} 의 아이콘을 만들고, 다시 만들고, 우리가 만든 것만 지운다`, async () => {
    const dir = temp();
    const o = { layout: l, port: 4999, data: path.join(dir, 'data'), platform, dir: path.join(dir, 'apps') };
    try {
      const file = await installIcon(o);
      assert.equal(await installIcon(o), file);
      assert.equal(path.basename(file), platform === 'darwin' ? 'AIC.app' : 'aic.desktop');
      const text = fs.readFileSync(platform === 'darwin' ? path.join(file, 'Contents', 'MacOS', 'AIC') : file, 'utf8');
      assert.match(text, /4999/);
      if (platform === 'darwin') assert.equal(fs.readFileSync(path.join(file, 'Contents', 'Resources', 'AIC.icns')).subarray(0, 4).toString(), 'icns');
      else assert.ok(fs.statSync(path.join(o.data, 'aic.png')).size > 500);
      assert.equal(removeIcon(o), file);
      assert.equal(fs.existsSync(file), false);
      assert.equal(removeIcon(o), null);

      // 같은 이름의 다른 것은 덮거나 지우지 않는다
      if (platform === 'darwin') {
        fs.mkdirSync(path.join(file, 'Contents'), { recursive: true });
        fs.writeFileSync(path.join(file, 'Contents', 'Info.plist'), '<plist/>');
      } else fs.writeFileSync(file, '[Desktop Entry]\nName=Mine\n');
      assert.throws(() => removeIcon(o), /was not made by AIC/);
      await assert.rejects(installIcon(o), /was not made by AIC/);
      assert.equal(fs.existsSync(file), true);
    } finally {
      gone(dir);
    }
  });
}

test('경로의 특수 글자를 macOS 의 셸과 Linux 의 Exec 규칙대로 적는다', () => {
  const { plist, script } = macFiles(['/opt/a b/node', "/x/it's/$HOME/aic.js", 'app'], "/opt/homebrew/bin:/u/it's/bin");
  assert.equal(script, `#!/bin/sh\nexport PATH='/opt/homebrew/bin:/u/it'\\''s/bin':"$PATH"\nexec '/opt/a b/node' '/x/it'\\''s/$HOME/aic.js' 'app'\n`);
  assert.ok(plist.includes(`<string>${ICON_MARK}</string>`));
  const entry = linuxEntry(['/opt/a b/node', '/x/$H/100%/`q"\\z', 'app'], '/d/aic.png');
  assert.ok(entry.includes('\nExec="/opt/a b/node" "/x/\\\\$H/100%%/\\\\`q\\\\"\\\\\\\\z" "app"\n'), entry);
});

test('Windows 의 바탕 화면 아이콘은 데이터 폴더의 바로 가기를 가리키고, 눌러서 켜지고, 옛 아이콘을 바꾸고, 다른 사람의 바로 가기는 건드리지 않는다', { skip: process.platform !== 'win32' }, async () => {
  const dir = temp();
  // 아이콘이 부르는 aic 대신 받은 인자를 적는 스크립트. 코어를 켜지 않는다
  const ran = path.join(dir, 'ran.json');
  const script = path.join(dir, 'fake aic.mjs');
  fs.writeFileSync(script, `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(ran)}, JSON.stringify(process.argv.slice(2)));\n`);
  const o = { layout: { ...l, nodeArgs: [script] }, port: 4999, data: path.join(dir, '내 데이터 ไทย 😀'), dir: path.join(dir, '바탕 화면 ไทย 😀'), mayBeCopy: () => false };
  const inner = path.join(o.data, 'AIC.lnk');
  const read = async (file: string) => {
    const script = '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$s=(New-Object -ComObject Shell.Application).NameSpace([IO.Path]::GetDirectoryName($env:LNK)).ParseName([IO.Path]::GetFileName($env:LNK)).GetLink;$icon="";$n=$s.GetIconLocation([ref]$icon);ConvertTo-Json @{target=$s.Path;args=$s.Arguments;icon="$icon,$n";description=$s.Description}';
    return JSON.parse((await exec('powershell.exe', ['-NoProfile', '-Command', script], { env: { ...process.env, LNK: file } })).stdout) as Record<string, string>;
  };
  try {
    // 옛 버전의 아이콘은 conhost 를 바로 가리킨다. 데이터 폴더가 앱 전용 사본일 수 있을 때의 아이콘도 이것이다
    const file = await installIcon({ ...o, mayBeCopy: () => true });
    assert.equal(file, path.join(o.dir, 'AIC.lnk'));
    assert.match((await read(file)).target, /\\conhost\.exe$/i);
    assert.equal(fs.existsSync(inner), false);

    assert.equal(await installIcon(o), file);
    assert.deepEqual([fs.readdirSync(o.dir), fs.readdirSync(o.data).sort()], [['AIC.lnk'], ['AIC.lnk', 'aic.ico']]);
    const s = await read(file);
    assert.equal(s.target, inner);
    assert.equal(s.icon, `${path.join(o.data, 'aic.ico')},0`);
    assert.ok(s.description.includes(ICON_MARK));
    assert.ok(!/conhost|node\.exe/i.test(fs.readFileSync(file).toString('latin1').replaceAll('\0', '')), '작업 관리자가 이 그림을 붙일 프로그램이 없다');
    const real = await read(inner);
    assert.match(real.target, /\\conhost\.exe$/i);
    assert.ok(real.args.startsWith('--headless '), real.args);
    // 읽는 쪽은 인자를 259자까지만 준다. 파일에는 모두 있다
    assert.ok(fs.readFileSync(inner).includes(Buffer.from(` app --port 4999 --data "${o.data}"`, 'utf16le')));
    assert.ok(!/key/i.test(JSON.stringify([s, real]).replaceAll('keys', '')));

    // 두 번 누른 것과 같이 셸로 연다
    await exec('powershell.exe', ['-NoProfile', '-Command', 'Invoke-Item -LiteralPath $env:LNK'], { env: { ...process.env, LNK: file } });
    for (const end = Date.now() + 20_000; !fs.existsSync(ran) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(JSON.parse(fs.readFileSync(ran, 'utf8')), ['app', '--port', '4999', '--data', o.data]);

    // conhost 를 쓰지 못하면 node 를 바로 부른다. 다시 만들어도 바탕 화면의 것은 그대로 데이터 폴더의 것을 가리킨다
    await installIcon({ ...o, headless: () => null });
    assert.match((await read(inner)).target, /node\.exe$/i);
    assert.equal((await read(file)).target, inner);
    // 새 아이콘을 바로 가리키는 것으로 되돌려도 된다
    await installIcon({ ...o, mayBeCopy: () => true });
    assert.match((await read(file)).target, /\\conhost\.exe$/i);
    await installIcon(o);
    assert.equal(removeIcon(o), file);
    assert.deepEqual([fs.readdirSync(o.dir), fs.readdirSync(o.data)], [[], []]);

    await exec('powershell.exe', ['-NoProfile', '-Command', '[IO.File]::WriteAllText($env:LNK,"");$s=(New-Object -ComObject Shell.Application).NameSpace([IO.Path]::GetDirectoryName($env:LNK)).ParseName("AIC.lnk").GetLink;$s.Path="C:\\Windows\\notepad.exe";$s.Save()'], { env: { ...process.env, LNK: file } });
    assert.throws(() => removeIcon(o), /was not made by AIC/);
    await assert.rejects(installIcon(o), /was not made by AIC/);
    assert.match((await read(file)).target, /notepad/i);
    assert.match(headlessConsole() ?? '', /conhost/);
  } finally {
    gone(dir);
  }
});

test('바로 가기의 대상을 바꾸지 못했으면 쓰지 않는다', () => {
  const lnk = (...names: Buffer[]) => Buffer.concat([Buffer.alloc(76), ...names]);
  const made = linkToLink(lnk(Buffer.from('AIC.lnq'), Buffer.from('AIC.lnq', 'utf16le')), 'AIC.lnq', 'AIC.lnk')!;
  assert.deepEqual(made.subarray(76), Buffer.concat([Buffer.from('AIC.lnk'), Buffer.from('AIC.lnk', 'utf16le')]));
  assert.equal(made.readUInt32LE(20), 0x800000);
  // 다른 것을 가리키거나(셸이 내용을 베낀 때) 짧은 이름으로 남아 있으면
  assert.equal(linkToLink(lnk(Buffer.from('conhost.exe')), 'AIC.lnq', 'AIC.lnk'), null);
  assert.equal(linkToLink(lnk(Buffer.from('AIC.LNQ'), Buffer.from('AIC.lnq', 'utf16le')), 'AIC.lnq', 'AIC.lnk'), null);
});

test('ico 와 icns 의 머리에 그림의 자리와 길이가 맞게 들어간다', () => {
  const ico = icoOf([{ side: 256, png: Buffer.from('abc') }, { side: 16, png: Buffer.from('de') }]);
  assert.deepEqual([ico.readUInt16LE(2), ico.readUInt16LE(4), ico[6], ico[22]], [1, 2, 0, 16]);
  assert.equal(ico.subarray(ico.readUInt32LE(18), ico.readUInt32LE(18) + ico.readUInt32LE(14)).toString(), 'abc');
  assert.equal(ico.subarray(ico.readUInt32LE(34)).toString(), 'de');
  const icns = icnsOf([{ type: 'ic07', png: Buffer.from('abc') }]);
  assert.deepEqual([icns.readUInt32BE(4), icns.length, icns.subarray(8, 12).toString(), icns.readUInt32BE(12)], [19, 19, 'ic07', 11]);
});

test('주소 줄 없는 창은 Edge 나 Chrome 으로 열고, 둘 다 없거나 macOS 면 기본 브라우저다', () => {
  const env = { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' };
  assert.match(appBrowser('win32', env, (f) => f.includes('chrome'))!, /chrome\.exe$/);
  assert.equal(appBrowser('win32', env, () => false), null);
  assert.equal(appBrowser('darwin', {}, () => true), null, '접속 구분자가 든 주소를 브라우저의 명령줄에 남기지 않는다');
  assert.equal(appBrowser('linux', {}, () => false, (c) => (c === 'chromium' ? '/usr/bin/chromium' : null)), '/usr/bin/chromium');
});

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

test('켜지 못한 까닭을 적은 화면에 접속 구분자와 태그를 넣지 않는다', () => {
  const dir = temp();
  const keep = process.env.AIC_NO_BROWSER;
  process.env.AIC_NO_BROWSER = '1';
  try {
    fs.writeFileSync(path.join(dir, 'keys.json'), JSON.stringify({ human: 'a'.repeat(40), ai: 'b'.repeat(40) }));
    const text = `Port 4320 <b>busy</b>\nScreen: http://127.0.0.1:4320/#key=${'c'.repeat(40)}\nai ${'b'.repeat(40)}`;
    assert.equal(withoutKeys(text, dir), 'Port 4320 <b>busy</b>\nScreen: http://127.0.0.1:4320/#key=...\nai ...');
    const html = fs.readFileSync(showStartError(text, dir, true), 'utf8');
    assert.ok(html.includes('AIC 를 켜지 못했습니다') && html.includes('&lt;b&gt;busy') && !/(a{40}|b{40}|c{40})/.test(html));
    assert.ok(fs.readFileSync(showStartError(text, dir, false), 'utf8').includes('AIC could not start'));
  } finally {
    if (keep === undefined) delete process.env.AIC_NO_BROWSER;
    else process.env.AIC_NO_BROWSER = keep;
    gone(dir);
  }
});

test('관리 창이 없는 옛 코어가 켜져 있으면 창을 열지 않고 끄고 다시 켜라고 한다', async () => {
  const dir = temp();
  const keep = process.env.AIC_NO_BROWSER;
  process.env.AIC_NO_BROWSER = '1';
  const { createServer } = await import('node:http');
  const old = createServer((req, res) => res.writeHead(req.url === '/api/capabilities' ? 200 : 404).end('{"error":"not found"}')).listen(0, '127.0.0.1');
  await new Promise((r) => old.once('listening', r));
  const { port } = old.address() as { port: number };
  try {
    fs.writeFileSync(path.join(dir, 'keys.json'), JSON.stringify({ human: 'h', ai: 'a' }));
    fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ pid: 1, port, url: `http://127.0.0.1:${port}`, data: dir, version: '1.30.0', startedAt: '', plugins: [] }));
    await assert.rejects(openManager(l, port, dir), /AIC 1\.30\.0 is still running.*Run aic stop/);
  } finally {
    old.close();
    if (keep === undefined) delete process.env.AIC_NO_BROWSER;
    else process.env.AIC_NO_BROWSER = keep;
    gone(dir);
  }
});

test('다시 켠 코어도 켤 때 준 인자를 그대로 쓰고, 켜지 못하면 까닭이 core.log 에 남는다', { timeout: 120_000 }, async () => {
  const dir = temp();
  const data = path.join(dir, 'data');
  const env = { ...process.env, AIC_NO_BROWSER: '1', AIC_NO_CODEX_SERVER: '1' };
  const aic = (...args: string[]) => exec(process.execPath, [...l.nodeArgs, ...args], { env, encoding: 'utf8' });
  const log = () => fs.readFileSync(path.join(data, 'core.log'), 'utf8');
  const until = async (what: string, ready: () => boolean) => {
    for (const end = Date.now() + 40_000; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) if (ready()) return;
    assert.fail(`${what}\n${log()}`);
  };
  const run = () => JSON.parse(fs.readFileSync(path.join(data, 'run.json'), 'utf8')) as { pid: number; port: number; url: string };
  const { createServer } = await import('node:net');
  let blocker = createServer();
  const restart = async () => {
    const { human } = JSON.parse(fs.readFileSync(path.join(data, 'keys.json'), 'utf8')) as { human: string };
    assert.equal((await fetch(`${run().url}/api/restart`, { method: 'POST', headers: { authorization: `Bearer ${human}` } })).status, 200);
  };
  try {
    await aic('start', '--background', '--port', '0', '--data', data, '--db', `sqlite:${path.join(dir, 'other.sqlite')}`);
    const first = run().pid;
    await restart();
    await until('다시 켜지지 않았다', () => fs.existsSync(path.join(data, 'run.json')) && run().pid !== first);
    assert.deepEqual([fs.existsSync(path.join(dir, 'other.sqlite')), fs.existsSync(path.join(data, 'aic.sqlite'))], [true, false]);
    // 앞의 코어가 놓은 포트를 새 코어보다 먼저 차지한다
    const { port } = run();
    await restart();
    for (let taken = false; !taken; ) {
      blocker = createServer((s) => s.on('error', () => undefined).destroy()).listen(port, '127.0.0.1');
      taken = await new Promise<boolean>((r) => blocker.once('listening', () => r(true)).once('error', () => r(false)));
    }
    await until('까닭이 없다', () => /Core stopped: could not start, exit code 1/.test(log()));
    assert.match(log().split('Core started').at(-1)!, new RegExp(`already using port ${port}`));
  } finally {
    blocker.close();
    await aic('stop', '--data', data).catch(() => undefined);
    gone(dir);
  }
});

test('aic app 은 코어를 켜고 접속 구분자를 출력하지 않으며, 켜지 못하면 오류 화면을 만든다', { timeout: 120_000 }, async () => {
  const dir = temp();
  const data = path.join(dir, 'data');
  const env = { ...process.env, AIC_NO_BROWSER: '1', AIC_NO_CODEX_SERVER: '1', AIC_APP_DIR: path.join(dir, 'apps') };
  const aic = (...args: string[]) => exec(process.execPath, [...l.nodeArgs, ...args], { env, encoding: 'utf8' });
  const { createServer } = await import('node:net');
  const blocker = createServer().listen(0, '127.0.0.1');
  await new Promise((r) => blocker.once('listening', r));
  const taken = (blocker.address() as { port: number }).port;
  try {
    const failed = (await aic('app', '--port', String(taken), '--data', data).then(() => null, (e) => e)) as { stderr: string } | null;
    assert.match(failed!.stderr, /start-app-error\.html/);
    assert.ok(fs.readFileSync(path.join(data, 'start-app-error.html'), 'utf8').includes(String(taken)));

    const out = await aic('app', '--port', '0', '--data', data);
    assert.match(out.stdout, /AIC is running/);
    const keys = JSON.parse(fs.readFileSync(path.join(data, 'keys.json'), 'utf8')) as { human: string; ai: string };
    const run = JSON.parse(fs.readFileSync(path.join(data, 'run.json'), 'utf8')) as { url: string };
    assert.ok(![keys.human, keys.ai].some((k) => `${out.stdout}${out.stderr}`.includes(k)));
    assert.equal((await fetch(`${run.url}/start.html`)).status, 200);

    // 관리 창의 [다시 켜기]. 포트와 데이터 폴더는 그대로이고 프로세스만 새것이다
    type Run = { pid: number; url: string; port: number; lan?: boolean };
    const now = () => JSON.parse(fs.readFileSync(path.join(data, 'run.json'), 'utf8')) as Run;
    const person = { method: 'POST', headers: { authorization: `Bearer ${keys.human}` } };
    const before = now();
    // 두 번 눌러도 하나만 켠다
    const [one] = await Promise.all([fetch(`${before.url}/api/restart`, person), fetch(`${before.url}/api/restart`, person).catch(() => null)]);
    assert.equal(one.status, 200);
    const back = async (old: number) => {
      for (const until = Date.now() + 40_000; Date.now() < until; await new Promise((r) => setTimeout(r, 200))) {
        const r = await fetch(`${before.url}/api/process`, { headers: person.headers }).then((x) => x.json() as Promise<{ pid?: number }>, () => null);
        if (r?.pid && r.pid !== old) return r.pid;
      }
      return assert.fail(fs.readFileSync(path.join(data, 'core.log'), 'utf8'));
    };
    const pid = await back(before.pid);
    assert.deepEqual([now().pid, now().port, now().url], [pid, before.port, before.url]);
    const log = fs.readFileSync(path.join(data, 'core.log'), 'utf8');
    assert.match(log, new RegExp(`Core stopped: restart request \\(AIC manager window\\), exit code 0[\\s\\S]*Core started: process ${pid},`));
    assert.equal(log.match(/Core started/g)!.length, 3, '켜지 못한 처음 것, 처음 코어, 다시 켠 코어');
    assert.ok(![keys.human, keys.ai].some((k) => log.includes(k)));

    await assert.rejects(aic('app', 'nope'), /Unknown command: aic app nope/);
    assert.match((await aic('app', 'install', '--data', data)).stdout, /move or reinstall Node\.js or AIC .*run aic app install again/);
  } finally {
    blocker.close();
    await aic('stop', '--data', data).catch(() => undefined);
    gone(dir);
  }
});
