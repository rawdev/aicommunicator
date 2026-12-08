// 데이터 폴더를 쓸 수 있는지와 비밀 파일의 권한(2026-12-08, data-folder.ts). Codex 의 Windows 샌드박스 계정은 사람의 사용자 폴더를 읽기만 해서
// 코어가 chmod 의 EPERM 으로 켜지지 않았다. 시험은 플랫폼, 계정 이름, 파일 쓰기를 바꿔 넣어 어느 컴퓨터에서나 같은 결과를 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertDataWritable,
  codexSandboxAccount,
  codexShellNextSteps,
  codexThreadId,
  DataFolderNotWritableError,
  dataFolderProblem,
  forgetOwnerOnlyWarnings,
  NO_SANDBOX_WORKAROUND,
  ownerOnly,
} from './data-folder.ts';
import { startCore } from './start.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aic-data-folder-'));
const eperm = () => Object.assign(new Error("EPERM: operation not permitted, open '...'"), { code: 'EPERM' });

test('ownerOnly: Windows 에서는 chmod 를 하지 않고, 그 밖에서 chmod 가 실패하면 파일마다 한 번만 경고하고 멈추지 않는다', () => {
  forgetOwnerOnlyWarnings();
  const calls: string[] = [];
  ownerOnly('a.json', { platform: 'win32', chmod: (f) => calls.push(f) });
  assert.equal(calls.length, 0, 'Windows 의 chmod 는 읽기 전용 표시만 바꾸므로 부르지 않는다');

  ownerOnly('a.json', { platform: 'linux', chmod: (f, mode) => calls.push(`${f} ${mode.toString(8)}`) });
  assert.deepEqual(calls, ['a.json 600']);

  const warnings: string[] = [];
  const failing = { platform: 'linux' as const, chmod: () => { throw eperm(); }, warn: (line: string) => warnings.push(line) };
  ownerOnly('secrets.json', failing);
  ownerOnly('secrets.json', failing);
  ownerOnly('other.json', failing);
  assert.deepEqual(warnings, [
    'Warning: could not limit secrets.json to its owner (EPERM). AIC goes on.',
    'Warning: could not limit other.json to its owner (EPERM). AIC goes on.',
  ]);
  forgetOwnerOnlyWarnings();
});

test('codexSandboxAccount: 계정 이름이나 USERPROFILE 의 마지막 이름이 CodexSandbox 로 시작하면 그 이름이다(대소문자 무시). CODEX_THREAD_ID 는 빈 값을 없는 것으로 본다', () => {
  assert.equal(codexSandboxAccount({ username: 'CodexSandboxOffline', env: {} }), 'CodexSandboxOffline');
  assert.equal(codexSandboxAccount({ username: 'codexsandboxonline', env: {} }), 'codexsandboxonline');
  assert.equal(codexSandboxAccount({ username: 'rawdev', env: { USERPROFILE: 'C:\\Users\\CodexSandboxOffline' } }), 'CodexSandboxOffline');
  assert.equal(codexSandboxAccount({ username: 'rawdev', env: { USERPROFILE: 'C:\\Users\\rawdev' } }), null);
  assert.equal(codexSandboxAccount({ username: 'MyCodexSandbox', env: {} }), null, '앞이 맞아야 한다');
  assert.equal(codexThreadId({ CODEX_THREAD_ID: '  ' }), null);
  assert.equal(codexThreadId({ CODEX_THREAD_ID: ' abc ' }), 'abc');
  assert.equal(codexThreadId({}), null);
});

test('dataFolderProblem: 쓸 수 있으면 null 이고 표시 파일을 남기지 않는다. 못 쓰면 한 문단의 글이고, Codex 의 샌드박스로 보이면 밖에서 켜는 방법과 그 뒤에 할 일을 적는다', () => {
  const data = path.join(tmp(), 'aic');
  assert.equal(dataFolderProblem(data, { username: 'rawdev', env: {} }), null);
  assert.deepEqual(fs.readdirSync(data), [], '표시 파일을 지웠다');

  const write = () => { throw eperm(); };
  const general = dataFolderProblem(data, { write, username: 'rawdev', env: {}, platform: 'win32' });
  assert.ok(general instanceof DataFolderNotWritableError);
  assert.equal(general.code, 'AIC_DATA_NOT_WRITABLE');
  assert.equal(general.sandbox, null);
  assert.equal(
    general.message,
    `AIC did not start: this program cannot create files in the data folder ${data} (EPERM). Make sure your account can write to that folder, or use another folder with --data or the environment variable AIC_HOME, then start AIC again.`,
  );

  // 샌드박스 계정: 누구의 계정으로 도는지, 사람에게 무엇을 부탁하는지, 그 뒤 start_work, 돌아가는 방법을 쓰지 말라는 것
  const sandbox = dataFolderProblem(data, { write, username: 'CodexSandboxOffline', env: {}, platform: 'win32' })!;
  assert.deepEqual(sandbox.sandbox, { account: 'CodexSandboxOffline' });
  assert.equal(
    sandbox.message,
    `AIC did not start: this runs inside Codex's sandbox (it runs commands as the Windows account CodexSandboxOffline), which can only read the AIC data folder ${data} (EPERM). Ask the person to run aic open (or aic start --background) in PowerShell from the Start menu, or run it outside the sandbox through Codex's approval (the person approves it), then call start_work again. ${NO_SANDBOX_WORKAROUND}`,
  );
  assert.match(NO_SANDBOX_WORKAROUND, /copying files into another user's folder/);
  assert.match(NO_SANDBOX_WORKAROUND, /USERPROFILE, HOME or CODEX_HOME/);

  // macOS 와 Linux 의 Codex 는 같은 계정으로 돌고 쓰기만 막는다. Codex 의 셸(CODEX_THREAD_ID)이면 샌드박스의 글이고 계정 이름은 없다
  const unix = dataFolderProblem(data, { write, username: 'rawdev', env: { CODEX_THREAD_ID: '00000000-0000-4000-8000-000000000001' }, platform: 'linux' })!;
  assert.deepEqual(unix.sandbox, { account: null });
  assert.match(unix.message, /^AIC did not start: this runs inside Codex's sandbox, which can only read/);
  assert.match(unix.message, /Ask the person to run aic open \(or aic start --background\) in a terminal outside Codex,/);

  // 폴더를 만들지 못하는 것도 같다. 키 값은 글에 없다
  const mkdir = dataFolderProblem(data, { mkdir: () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); }, username: 'rawdev', env: {} })!;
  assert.match(mkdir.message, /\(EACCES\)/);
  assert.throws(() => assertDataWritable(data, { write, username: 'rawdev', env: {} }), DataFolderNotWritableError);
});

test('codexShellNextSteps: Codex 의 셸에서 AI 가 할 일을 차례로 적는다. start_work 가 먼저고, 코어에 닿지 못하면 aic open, watcher 가 실패하면 점검 명령이다', () => {
  const thread = '00000000-0000-4000-8000-000000000002';
  const text = codexShellNextSteps(thread, 'win32');
  const order = [
    'Do not run aic watch yourself in this chat.',
    `First call start_work of the aic MCP server with codex_thread set to the value of CODEX_THREAD_ID (${thread}); the core runs as the person's account and starts the watcher.`,
    'If start_work cannot reach the core, ask the person to run aic open in PowerShell from the Start menu, then call start_work again.',
    `If start_work says the watcher failed, ask the person to run aic watch --check-codex --thread ${thread} in PowerShell from the Start menu, or run it yourself outside the sandbox through Codex's approval (the person approves it), so that it runs as the person's account.`,
    NO_SANDBOX_WORKAROUND,
  ];
  assert.equal(text, order.join(' '));
  const unknown = codexShellNextSteps(null, 'darwin');
  assert.match(unknown, /codex_thread set to the value of CODEX_THREAD_ID;/);
  assert.match(unknown, /aic watch --check-codex --thread <CODEX_THREAD_ID> in a terminal outside Codex/);
  assert.doesNotMatch(text + unknown, /[—·]/);
});

test('startCore: 데이터 폴더에 쓰지 못하면 저장소를 열기 전에 그 글로 멈춘다', async () => {
  // 파일을 데이터 폴더로 주면 그 아래에 아무것도 만들 수 없다(어느 계정, 어느 플랫폼에서도 같다)
  const file = path.join(tmp(), 'not-a-folder');
  fs.writeFileSync(file, '');
  await assert.rejects(startCore({ port: 0, data: file, pluginDirs: [], log: () => undefined, error: () => undefined }), (e: unknown) => {
    assert.ok(e instanceof DataFolderNotWritableError);
    assert.match(e.message, /^AIC did not start: this program cannot create files in the data folder /);
    return true;
  });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['not-a-folder'], '저장소 파일을 만들지 않았다');
});
