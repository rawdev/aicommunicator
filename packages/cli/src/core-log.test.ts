// core-log.ts 의 시험(rawdev 2026-12-04). 뒤에서 켠 코어의 기록에 줄마다 시각이 붙는지, 키와 비밀번호를 가리는지, 끝날 때 까닭을 남기는지,
// 잡히지 않은 예외와 처리되지 않은 promise 거부에서 시각과 stack 을 남기고 종료 코드 1 로 끝나는지 본다. 끝나는 일은 이 시험 프로세스가 아니라
// 작은 스크립트를 따로 켜서 본다. 실제로 뒤에서 켠 코어의 처음과 끝 줄은 cli.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { lineStamper, localTime, redact } from './core-log.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aic-core-log-'));
/** 줄 처음의 시각. 2026-12-04T15:46:58.123+09:00 꼴이다. */
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2} /;
const KEY = 'f'.repeat(64);

test('시각은 이 컴퓨터의 시각에 시간대 차이를 붙인 ISO 8601 이고, 같은 순간을 가리킨다', () => {
  const d = new Date('2026-12-04T06:46:58.123Z');
  const s = localTime(d);
  assert.match(`${s} `, STAMP);
  assert.equal(Date.parse(s), d.getTime(), '읽으면 같은 순간이다');
  const offset = -d.getTimezoneOffset();
  const sign = offset < 0 ? '-' : '+';
  assert.ok(s.endsWith(`${sign}${String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0')}:${String(Math.abs(offset) % 60).padStart(2, '0')}`), s);
});

test('줄의 처음마다 시각을 붙이고, 나뉘어 온 한 줄에는 한 번만 붙인다', () => {
  let i = 0;
  const times = [new Date('2026-12-04T00:00:01Z'), new Date('2026-12-04T00:00:02Z'), new Date('2026-12-04T00:00:03Z'), new Date('2026-12-04T00:00:04Z')];
  const s = lineStamper(() => times[i++]);
  const t = (n: number) => localTime(times[n]);
  assert.equal(s.stamp('첫 줄\n둘째 줄\n'), `${t(0)} 첫 줄\n${t(1)} 둘째 줄\n`);
  assert.equal(s.atLineStart(), true);
  assert.equal(s.stamp('나뉜 '), `${t(2)} 나뉜 `);
  assert.equal(s.atLineStart(), false);
  assert.equal(s.stamp('줄\r\n'), '줄\r\n', '줄 가운데에는 붙이지 않는다');
  assert.equal(s.stamp(''), '');
  assert.equal(s.stamp('끝'), `${t(3)} 끝`);
});

test('키, Bearer 값, 화면 주소의 #key=, 접속 주소의 비밀번호, password= 는 가린다', () => {
  assert.equal(redact(`Screen: http://127.0.0.1:4320/#key=${KEY}`, [KEY]), 'Screen: http://127.0.0.1:4320/#key=<key>');
  assert.equal(redact(`Screen: http://127.0.0.1:4320/#key=${'a'.repeat(64)}`), 'Screen: http://127.0.0.1:4320/#key=<key>', '알려 주지 않은 키도 #key= 꼴이면 가린다');
  assert.equal(redact(`key ${KEY} in text`, [KEY]), 'key <key> in text');
  assert.equal(redact('authorization: Bearer abc.def-123'), 'authorization: Bearer <key>');
  assert.equal(redact('Could not open postgres://aic:s3cret@db.example.com:5432/aic'), 'Could not open postgres://aic:***@db.example.com:5432/aic');
  assert.equal(redact('sqlserver://sa:p@ss@host:1433/aic?encrypt=true'), 'sqlserver://sa:***@host:1433/aic?encrypt=true', '비밀번호 안의 @ 앞까지만이 아니라 주소 앞의 @ 까지 가린다');
  assert.equal(redact('Server=db;User Id=sa;Password=hunter2;Encrypt=true'), 'Server=db;User Id=sa;Password=***;Encrypt=true');
  assert.equal(redact('http://127.0.0.1:4320/mcp and port 4320'), 'http://127.0.0.1:4320/mcp and port 4320', '비밀번호가 없는 주소는 그대로다');
  assert.equal(redact('short', ['abc']), 'short', '짧은 값은 가리지 않는다');
});

/** core-log.ts 를 켠 작은 스크립트를 따로 돌린다. body 는 기록을 켠 뒤에 돈다. */
function runScript(body: string, secrets = `() => [${JSON.stringify(KEY)}]`): { code: number | null; log: string; lines: string[] } {
  const dir = tmp();
  const file = path.join(dir, 'core.log');
  const script = path.join(dir, 'script.ts');
  fs.writeFileSync(
    script,
    [
      `import { installCoreLog, noteExitReason } from ${JSON.stringify(pathToFileURL(path.join(here, 'core-log.ts')).href)};`,
      `installCoreLog(${JSON.stringify(file)}, { version: '9.9.9', port: 4999, data: ${JSON.stringify(dir)}, secrets: ${secrets} });`,
      'void noteExitReason;',
      body,
    ].join('\n'),
  );
  // 임시 폴더에서는 tsx 를 이름으로 찾지 못하므로 이 저장소의 것을 경로로 준다(paths.ts 의 layout 과 같다)
  const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), script], { encoding: 'utf8', cwd: dir, timeout: 30_000 });
  const log = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  return { code: r.status, log, lines: log.split('\n').filter((l) => l !== '') };
}

test('도는 동안 생기거나 바뀐 비밀 값(휴대폰 앱의 새 QR 코드)도 가린다', () => {
  const r = runScript(
    ["globalThis.known = ['first-key-1', 'phone-secret-1'];", "console.log('a phone-secret-1 b');", "globalThis.known = ['first-key-1', 'phone-secret-2'];", "console.log('c phone-secret-2 d first-key-1');"].join('\n'),
    '() => globalThis.known ?? []',
  );
  const text = r.lines.map((l) => l.replace(STAMP, ''));
  assert.deepEqual(text.slice(1, 3), ['a <key> b', 'c <key> d <key>'], r.log);
});

test('켤 때 한 줄, 끝날 때 까닭과 종료 코드 한 줄을 남기고, 모든 줄 앞에 시각이 있으며 키는 적지 않는다', () => {
  const r = runScript(
    [
      `console.log('Screen: http://127.0.0.1:4999/#key=${KEY}');`,
      "console.error('ConnectionError: Failed to connect to db:1433 in 15000ms (ETIMEOUT)');",
      "process.stdout.write('나뉜 ');",
      "process.stdout.write('한 줄\\n여러 줄의\\n둘째\\n');",
      "noteExitReason('stop request (aic stop)');",
      "noteExitReason('signal SIGTERM');",
      'process.exit(3);',
    ].join('\n'),
  );
  assert.equal(r.code, 3);
  assert.ok(r.lines.length >= 7, r.log);
  for (const line of r.lines) assert.match(line, STAMP, line);
  const text = r.lines.map((l) => l.replace(STAMP, ''));
  assert.match(text[0], new RegExp(`^Core started: process \\d+, aicommunicator 9\\.9\\.9, port 4999, data folder .+$`));
  assert.deepEqual(text.slice(1, 6), ['Screen: http://127.0.0.1:4999/#key=<key>', 'ConnectionError: Failed to connect to db:1433 in 15000ms (ETIMEOUT)', '나뉜 한 줄', '여러 줄의', '둘째']);
  assert.equal(text.at(-1), 'Core stopped: stop request (aic stop), exit code 3', '처음 적은 까닭을 쓴다');
  assert.ok(!r.log.includes(KEY));
});

test('처리되지 않은 promise 거부: 바꾸기 전처럼 종료 코드 1 로 끝나고, 시각과 stack 과 까닭을 남긴다', () => {
  const r = runScript("setTimeout(() => console.log('still running'), 3000);\nPromise.reject(new Error('boom'));");
  assert.equal(r.code, 1);
  assert.ok(!r.log.includes('still running'), '거부 뒤에 계속 돌지 않는다');
  for (const line of r.lines) assert.match(line, STAMP, line);
  const at = r.lines.findIndex((l) => l.replace(STAMP, '') === 'Unhandled promise rejection: Error: boom');
  assert.ok(at > 0, r.log);
  assert.match(r.lines[at + 1].replace(STAMP, ''), /^ {4}at /, 'stack 이 이어진다');
  assert.equal(r.lines.at(-1)!.replace(STAMP, ''), 'Core stopped: unhandled promise rejection, exit code 1');
});

test('잡히지 않은 예외: 종료 코드 1 로 끝나고, 시각과 stack 과 까닭을 남긴다. 앞서 적은 까닭이 있으면 함께 적는다', () => {
  const r = runScript(
    [
      "process.stdout.write('줄 가운데');",
      "noteExitReason('signal SIGINT');",
      "setTimeout(() => { throw new Error('kaboom'); }, 10);",
      "setTimeout(() => console.log('still running'), 3000);",
    ].join('\n'),
  );
  assert.equal(r.code, 1);
  assert.ok(!r.log.includes('still running'));
  for (const line of r.lines) assert.match(line, STAMP, line);
  const text = r.lines.map((l) => l.replace(STAMP, ''));
  assert.ok(text.includes('줄 가운데'), '줄 가운데서 끝난 글 뒤에도 새 줄에서 시작한다');
  assert.ok(text.includes('Uncaught exception: Error: kaboom'), r.log);
  assert.equal(text.at(-1), 'Core stopped: signal SIGINT, then uncaught exception, exit code 1');
});
