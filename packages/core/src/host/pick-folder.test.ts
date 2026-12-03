// 이 컴퓨터의 폴더 고르는 창의 명령(work-folder.md 12절 30번). 진짜 창은 띄우지 않는다. 명령을 만드는 일(pickCommand)이 시작 폴더와 제목을
// 스크립트의 글이나 셸 문장에 넣지 않고 인자 한 칸이나 환경 변수로만 넘기는지, 명령의 끝을 읽는 일(readPicked), 한 번에 하나와 시간 한도를
// execFile 대신 넣은 가짜로 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AicError } from '../engine/engine.ts';
import { folderPicker, MAC_PICK_SCRIPT, PICK_TIMEOUT_MS, pickCommand, pickTool, readPicked, WINDOWS_PICK_SCRIPT, type RunFile } from './pick-folder.ts';

/** 셸이나 스크립트에 들어가면 다른 일을 하는 글. */
const NASTY_TITLE = `제목 "; rm -rf / #' $(whoami) \`id\` %PATH% $env:USERNAME & del *.* | calc\n end run -- --title`;
const NASTY_START_WIN = `C:\\Users\\a b\\"; Remove-Item -Recurse C:\\ #'$(calc)\`%TEMP%`;
const NASTY_START_POSIX = `/home/a b/"; rm -rf ~ #'$(id)\`x\`$HOME/-rf`;

/** -EncodedCommand 의 값을 PowerShell 이 읽는 글로 되돌린다. */
const decoded = (args: string[]) => Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');

test('Windows: PowerShell 5.1 을 절대 경로로 부르고, 스크립트는 늘 같은 글이며 시작 폴더와 제목은 환경 변수로만 넘긴다', () => {
  const env = { SystemRoot: 'C:\\Windows' };
  const a = pickCommand({ kind: 'windows' }, { start: NASTY_START_WIN, title: NASTY_TITLE }, env);
  const b = pickCommand({ kind: 'windows' }, { start: 'D:\\other', title: 'plain' }, env);
  assert.equal(a.file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual(a.args.slice(0, 4), ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand']);
  assert.equal(a.args.length, 5);
  // 요청마다 바뀌는 것은 환경 변수뿐이다
  assert.deepEqual(a.args, b.args);
  assert.equal(decoded(a.args), WINDOWS_PICK_SCRIPT);
  assert.deepEqual(a.env, { AIC_PICK_TITLE: NASTY_TITLE, AIC_PICK_START: NASTY_START_WIN });
  for (const arg of a.args) {
    assert.ok(!arg.includes('rm -rf') && !arg.includes('Remove-Item') && !arg.includes('whoami'), arg.slice(0, 80));
  }
  assert.ok(!WINDOWS_PICK_SCRIPT.includes('rm -rf') && !WINDOWS_PICK_SCRIPT.includes('Remove-Item'));
  // 스크립트는 환경 변수를 읽어 C# 의 인자로만 넘긴다(Invoke-Expression 같은 것이 없다)
  assert.match(WINDOWS_PICK_SCRIPT, /\[AicFolderPicker\]::Pick\(\$env:AIC_PICK_TITLE, \$env:AIC_PICK_START\)/);
  assert.doesNotMatch(WINDOWS_PICK_SCRIPT, /Invoke-Expression|\biex\b|Start-Process|ExpandString/i);
  // Vista 부터의 폴더 고르는 창(IFileOpenDialog, FOS_PICKFOLDERS)과 맨 위에 두는 주인 창
  assert.match(WINDOWS_PICK_SCRIPT, /FOS_PICKFOLDERS = 0x20/);
  assert.match(WINDOWS_PICK_SCRIPT, /owner\.TopMost = true/);
  // SystemRoot 가 없으면 C:\Windows 다. PATH 를 거치지 않는다
  assert.equal(pickCommand({ kind: 'windows' }, {}, {}).file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
});

test('macOS: osascript 의 스크립트는 늘 같은 -e 줄이고, 제목과 시작 폴더는 run 처리기가 받는 인자 두 칸이다', () => {
  const a = pickCommand({ kind: 'mac' }, { start: NASTY_START_POSIX, title: NASTY_TITLE });
  const b = pickCommand({ kind: 'mac' }, { start: '/tmp', title: 'plain' });
  assert.equal(a.file, '/usr/bin/osascript');
  const script = MAC_PICK_SCRIPT.flatMap((line) => ['-e', line]);
  assert.deepEqual(a.args, [...script, NASTY_TITLE, NASTY_START_POSIX]);
  assert.deepEqual(b.args.slice(0, -2), script);
  assert.deepEqual(a.env, {});
  for (const line of MAC_PICK_SCRIPT) assert.ok(!line.includes('rm -rf') && !line.includes('whoami'));
  // 시작 폴더는 절대 경로일 때만 쓴다(옵션처럼 읽히는 글을 넘기지 않는다)
  assert.deepEqual(pickCommand({ kind: 'mac' }, { start: '-rf', title: 't' }).args.slice(-2), ['t', '']);
});

test('Linux: zenity 와 kdialog 에는 제목과 시작 폴더가 인자 한 칸씩으로 간다', () => {
  const z = pickCommand({ kind: 'zenity', file: '/usr/bin/zenity' }, { start: NASTY_START_POSIX, title: NASTY_TITLE });
  assert.deepEqual(z, { kind: 'zenity', file: '/usr/bin/zenity', args: ['--file-selection', '--directory', '--title', NASTY_TITLE, '--filename', `${NASTY_START_POSIX}/`], env: {} });
  const k = pickCommand({ kind: 'kdialog', file: '/usr/bin/kdialog' }, { start: NASTY_START_POSIX, title: NASTY_TITLE });
  assert.deepEqual(k, { kind: 'kdialog', file: '/usr/bin/kdialog', args: ['--title', NASTY_TITLE, '--getexistingdirectory', NASTY_START_POSIX], env: {} });
  // 시작 폴더가 없거나 절대 경로가 아니면 zenity 는 빼고, kdialog 는 HOME 에서 연다
  assert.deepEqual(pickCommand({ kind: 'zenity', file: '/z' }, { start: 'relative', title: 't' }).args, ['--file-selection', '--directory', '--title', 't']);
  assert.deepEqual(pickCommand({ kind: 'kdialog', file: '/k' }, { title: 't' }, { HOME: '/home/me' }).args, ['--title', 't', '--getexistingdirectory', '/home/me']);
});

test('창을 띄울 도구: Windows 와 macOS 는 늘 있고, Linux 는 화면과 zenity 나 kdialog 가 있어야 한다', () => {
  assert.deepEqual(pickTool('win32', {}), { kind: 'windows' });
  assert.deepEqual(pickTool('darwin', {}), { kind: 'mac' });
  assert.equal(pickTool('linux', { PATH: '/usr/bin' }), null, '화면(DISPLAY, WAYLAND_DISPLAY)이 없다');
  assert.equal(pickTool('linux', { DISPLAY: ':0', PATH: '' }), null, 'zenity 도 kdialog 도 없다');
  assert.equal(folderPicker({ platform: 'linux', env: { PATH: '' } }), undefined, '도구가 없으면 고르는 방법이 없다(features.pickFolder 가 false)');
  // PATH 의 구분 글자가 : 라 드라이브 글자가 든 Windows 의 임시 폴더로는 보지 않는다
  if (process.platform !== 'win32') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-pick-tool-'));
    try {
      fs.writeFileSync(path.join(dir, 'kdialog'), '#!/bin/sh\n', { mode: 0o755 });
      assert.deepEqual(pickTool('linux', { WAYLAND_DISPLAY: 'wayland-0', PATH: dir }), { kind: 'kdialog', file: path.join(dir, 'kdialog') });
      fs.writeFileSync(path.join(dir, 'zenity'), '#!/bin/sh\n', { mode: 0o755 });
      assert.deepEqual(pickTool('linux', { DISPLAY: ':0', PATH: dir }), { kind: 'zenity', file: path.join(dir, 'zenity') }, 'zenity 가 먼저다');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('명령의 끝 읽기: 고른 경로, 취소는 null, 실패는 던진다', () => {
  const korean = 'C:\\작업\\한글 폴더';
  assert.equal(readPicked('windows', 0, `OK:${Buffer.from(korean, 'utf8').toString('base64')}`), korean);
  assert.equal(readPicked('windows', 0, 'CANCEL'), null);
  assert.throws(() => readPicked('windows', 1, '', 'Add-Type failed'), /The folder picker failed: Add-Type failed/);
  assert.throws(() => readPicked('windows', 0, 'C:\\raw path'), /The folder picker failed/);
  assert.equal(readPicked('mac', 0, '/Users/me/작업 폴더/\n'), '/Users/me/작업 폴더');
  assert.equal(readPicked('mac', 0, '\n'), null, '스크립트가 취소를 빈 글로 바꾼다');
  assert.equal(readPicked('mac', 1, '', 'execution error: User canceled. (-128)'), null);
  assert.equal(readPicked('zenity', 0, '/home/me/folder ends with space \n'), '/home/me/folder ends with space ', '끝의 줄바꿈만 뗀다');
  assert.equal(readPicked('zenity', 1, ''), null);
  assert.equal(readPicked('kdialog', 1, ''), null);
  assert.throws(() => readPicked('zenity', 5, '', 'timeout'), /The folder picker failed: timeout/);
});

test('folderPicker: execFile 에 셸 없이 정해진 인자와 시간 한도를 넘기고, 한 번에 창 하나만 띄우며, 시간이 다 되면 취소와 같다', async () => {
  const calls: Array<{ file: string; args: string[]; options: Record<string, unknown>; done: Parameters<RunFile>[3] }> = [];
  const run: RunFile = (file, args, options, done) => {
    calls.push({ file, args, options: options as unknown as Record<string, unknown>, done });
    return undefined;
  };
  const pick = folderPicker({ platform: 'win32', env: { SystemRoot: 'C:\\Windows', KEEP: '1' }, run })!;
  assert.equal(typeof pick, 'function');
  const first = pick({ start: NASTY_START_WIN, title: NASTY_TITLE });
  assert.equal(calls.length, 1);
  const c = calls[0];
  assert.equal(c.file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.equal(decoded(c.args), WINDOWS_PICK_SCRIPT);
  assert.equal('shell' in c.options, false, '셸을 거치지 않는다');
  assert.deepEqual([c.options.windowsHide, c.options.timeout, c.options.encoding], [true, PICK_TIMEOUT_MS, 'utf8']);
  assert.deepEqual(
    [(c.options.env as Record<string, string>).KEEP, (c.options.env as Record<string, string>).AIC_PICK_TITLE, (c.options.env as Record<string, string>).AIC_PICK_START],
    ['1', NASTY_TITLE, NASTY_START_WIN],
  );
  // 열려 있는 동안 다른 요청은 picker_busy 로 거절하고 명령을 더 띄우지 않는다
  await assert.rejects(pick({ title: 'again' }), (e: unknown) => e instanceof AicError && e.reason === 'picker_busy');
  assert.equal(calls.length, 1);
  c.done(null, `OK:${Buffer.from('C:\\고른 곳', 'utf8').toString('base64')}`, '');
  assert.equal(await first, 'C:\\고른 곳');
  // 끝난 뒤에는 다시 띄운다. 취소는 null 이다
  const second = pick({});
  calls[1].done(null, 'CANCEL', '');
  assert.equal(await second, null);
  // 시간이 다 되어 닫은 창은 취소와 같다
  const third = pick({});
  calls[2].done(Object.assign(new Error('killed'), { killed: true, code: null, signal: 'SIGTERM' }) as never, '', '');
  assert.equal(await third, null);
  // 프로그램을 띄우지 못하면 던지고, 그 뒤에도 다시 띄울 수 있다
  const fourth = pick({});
  calls[3].done(Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }) as never, '', '');
  await assert.rejects(fourth, /Could not show the folder picker: spawn ENOENT/);
  const fifth = pick({});
  calls[4].done(Object.assign(new Error('exit 1'), { code: 1 }) as never, '', 'COM failure');
  await assert.rejects(fifth, /The folder picker failed: COM failure/);
  const sixth = pick({});
  assert.equal(calls.length, 6);
  calls[5].done(null, 'CANCEL', '');
  assert.equal(await sixth, null);
  // 시간 한도는 바꿀 수 있다
  const short = folderPicker({ platform: 'win32', env: {}, timeoutMs: 1234, run })!;
  void short({});
  assert.equal(calls[6].options.timeout, 1234);
  calls[6].done(null, 'CANCEL', '');
});
