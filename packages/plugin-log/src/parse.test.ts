// 줄 읽기(src/parse.js)의 형식들. 논리와 화면이 같은 계산을 쓰므로 Node 에서 바로 부른다. 화면 파일에 넣은 글이 parse.js 와 같은지도 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { logCompile, logEpoch, logFormatName, logFormatProblem, logLevelOf, logParse, logPatternProblem, type LogFormat } from './parse.js';

const line = (f: LogFormat, raw: string) => logCompile(f)!.line(raw);

test('화면 파일의 parse:begin 과 parse:end 사이는 src/parse.js 의 것과 같다(build.mjs 가 넣는다)', () => {
  const unix = (t: string) => t.replace(/\r\n/g, '\n');
  const part = (t: string) => t.slice(t.indexOf('// parse:begin'), t.indexOf('// parse:end'));
  const src = part(unix(fs.readFileSync(new URL('./parse.js', import.meta.url), 'utf8')));
  const ui = part(unix(fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8')));
  assert.ok(src.length > 1000);
  assert.equal(ui, src);
});

test('iso: 시각 뒤의 수준 낱말(대문자, 대괄호)을 빼고, 수준이 아닌 낱말은 글에 남긴다', () => {
  const f: LogFormat = { preset: 'iso' };
  assert.deepEqual(line(f, '2026-12-09T10:00:00Z INFO Server started'), { time: '2026-12-09T10:00:00Z', level: 'info', text: 'Server started' });
  assert.deepEqual(line(f, '2026-12-09T10:00:01.250+09:00 [ERROR] Connection refused'), { time: '2026-12-09T10:00:01.250+09:00', level: 'error', text: 'Connection refused' });
  assert.deepEqual(line(f, '2026-12-09T10:00:02Z Server started'), { time: '2026-12-09T10:00:02Z', level: '', text: 'Server started' });
  assert.deepEqual(line(f, '2026-12-09T10:00:03Z level=warn msg="disk 91%"'), { time: '2026-12-09T10:00:03Z', level: 'warn', text: 'level=warn msg="disk 91%"' });
  assert.equal(line(f, '2026-12-09 10:00:00 INFO not iso'), null);
  assert.equal(line(f, '    at com.example.Main.run(Main.java:42)'), null);
});

test('space-date: 파이썬 logging 과 log4j 의 줄. 수준이 가운데 있으면 글은 그대로 두고 수준만 찾는다', () => {
  const f: LogFormat = { preset: 'space-date' };
  assert.deepEqual(line(f, '2026-12-09 10:00:00,123 [WARN] Slow query (812 ms)'), { time: '2026-12-09 10:00:00,123', level: 'warn', text: 'Slow query (812 ms)' });
  assert.deepEqual(line(f, '2026-12-09 10:00:00,123 - app.db - ERROR - Lost connection'), { time: '2026-12-09 10:00:00,123', level: 'error', text: '- app.db - ERROR - Lost connection' });
  assert.deepEqual(line(f, '2026-12-09 10:00:00.5 [main] DEBUG com.example.App - ready'), { time: '2026-12-09 10:00:00.5', level: 'debug', text: '[main] DEBUG com.example.App - ready' });
  assert.deepEqual(line(f, '[2026-12-09 10:00:00] warning: cache is cold'), { time: '2026-12-09 10:00:00', level: 'warn', text: 'cache is cold' });
  assert.equal(line(f, '2026-12-09T10:00:00Z INFO iso'), null);
});

test('syslog: PRI 가 있으면 그 심각도, 없으면 메시지 앞의 수준 낱말. 글은 호스트와 프로그램을 포함한다', () => {
  const f: LogFormat = { preset: 'syslog' };
  assert.deepEqual(line(f, 'Dec  9 10:00:00 web1 nginx[123]: started'), { time: 'Dec  9 10:00:00', level: '', text: 'web1 nginx[123]: started' });
  assert.deepEqual(line(f, 'Dec 19 10:00:00 web1 app[9]: ERROR could not bind'), { time: 'Dec 19 10:00:00', level: 'error', text: 'web1 app[9]: ERROR could not bind' });
  assert.deepEqual(line(f, '<12>Dec  9 10:00:00 web1 kernel: low memory'), { time: 'Dec  9 10:00:00', level: 'warn', text: 'web1 kernel: low memory' });
  assert.equal(line(f, '<11>Dec  9 10:00:00 web1 kernel: x')!.level, 'error');
  assert.equal(line(f, '<14>Dec  9 10:00:00 web1 kernel: x')!.level, 'info');
  assert.equal(line(f, '<15>Dec  9 10:00:00 web1 kernel: x')!.level, 'debug');
});

test('access: combined 와 common 접근 로그. 5xx 는 error, 4xx 는 warn, 나머지는 info 이고 글은 시각을 뺀 줄이다', () => {
  const f: LogFormat = { preset: 'access' };
  const combined = '203.0.113.9 - - [09/Dec/2026:10:00:00 +0900] "GET /api/orders HTTP/1.1" 502 157 "-" "curl/8.4.0"';
  assert.deepEqual(line(f, combined), { time: '09/Dec/2026:10:00:00 +0900', level: 'error', text: '203.0.113.9 - - "GET /api/orders HTTP/1.1" 502 157 "-" "curl/8.4.0"' });
  assert.equal(line(f, '203.0.113.9 - alice [09/Dec/2026:10:00:01 +0900] "GET /x HTTP/1.1" 404 0')!.level, 'warn');
  assert.equal(line(f, '203.0.113.9 - - [09/Dec/2026:10:00:02 +0900] "GET / HTTP/1.1" 200 512 "-" "x"')!.level, 'info');
  assert.equal(line(f, 'not an access line'), null);
});

test('json: 시각, 수준, 글의 칸을 읽고 나머지 칸은 글 뒤에 붙인다. 수의 시각과 pino 의 수준도 읽는다', () => {
  const f: LogFormat = { preset: 'json' };
  assert.deepEqual(line(f, '{"time":"2026-12-09T10:00:00Z","level":"error","msg":"payment failed","order":42}'), { time: '2026-12-09T10:00:00Z', level: 'error', text: 'payment failed {"order":42}' });
  assert.deepEqual(line(f, '{"ts":1765274400000,"severity":"WARNING","message":"retrying"}'), { time: '2025-12-09T10:00:00.000Z', level: 'warn', text: 'retrying' });
  assert.deepEqual(line(f, '{"level":30,"time":1765274400,"msg":"ok"}'), { time: '2025-12-09T10:00:00.000Z', level: 'info', text: 'ok' });
  assert.equal(line(f, '{"level":50,"msg":"boom"}')!.level, 'error');
  assert.deepEqual(line(f, '{"a":1}'), { time: '', level: '', text: '{"a":1}' });
  assert.equal(line(f, 'not json'), null);
  assert.equal(line(f, '{"broken":'), null);
  assert.equal(line(f, '[1,2]'), null);
});

test('logEpoch 는 Date 없이 초와 밀리초를 ISO 8601(UTC)로 바꾼다. 여러 날짜에서 Date 와 같다', () => {
  for (const ms of [0, 951782400000, 1709164800123, 1765274400000, 4102444799999, 253402300799999]) {
    if (ms < 1e11) continue;
    assert.equal(logEpoch(ms), new Date(ms).toISOString(), String(ms));
    // 1e11 보다 큰 수는 밀리초로 본다(초로는 5138년 뒤다)
    if (ms / 1000 < 1e11) assert.equal(logEpoch(ms / 1000), new Date(ms).toISOString(), `${ms} as seconds`);
  }
  assert.equal(logEpoch(12345), '12345');
  assert.equal(logEpoch(-1), '-1');
});

test('수준 낱말: 표준 낱말, 형식의 levels(대소문자 무시), HTTP 상태와 pino 의 수', () => {
  assert.equal(logLevelOf('FATAL'), 'error');
  assert.equal(logLevelOf('Warning'), 'warn');
  assert.equal(logLevelOf('notice'), 'info');
  assert.equal(logLevelOf('TRACE'), 'debug');
  assert.equal(logLevelOf('E'), '');
  assert.equal(logLevelOf('e', { E: 'error' }), 'error');
  assert.equal(logLevelOf('INFO', { INFO: 'debug' }), 'debug');
  assert.equal(logLevelOf('503'), 'error');
  assert.equal(logLevelOf('404'), 'warn');
  assert.equal(logLevelOf('40'), 'warn');
  assert.equal(logLevelOf('7'), '');
  assert.equal(logLevelOf(''), '');
  assert.equal(logLevelOf(undefined), '');
});

test('사용자 정규식: time, level, text 묶음과 levels 로 읽고, 1000자 넘는 줄은 앞 1000자만 견주고 나머지는 글에 붙인다', () => {
  const f: LogFormat = { pattern: '^(?<time>\\d{2}:\\d{2}:\\d{2}) (?<level>[EWID]) (?<text>.*)$', levels: { E: 'error', W: 'warn', I: 'info', D: 'debug' }, name: 'short' };
  assert.equal(logFormatProblem(f), null);
  assert.equal(logFormatName(f), 'short');
  assert.deepEqual(line(f, '10:00:00 E disk full'), { time: '10:00:00', level: 'error', text: 'disk full' });
  assert.equal(line(f, '10:00:00 X odd'), null);
  const long = `10:00:00 W ${'x'.repeat(1500)}`;
  const got = line(f, long)!;
  assert.equal(got.level, 'warn');
  assert.equal(got.text.length, long.length - '10:00:00 W '.length);
  assert.equal(line({ pattern: '^(?<text>abc.*)$', ignoreCase: true }, 'ABCdef')!.text, 'ABCdef');
  assert.equal(line({ pattern: '^(?<text>abc.*)$' }, 'ABCdef'), null);
  // 줄의 처음부터만 견준다(sticky)
  assert.equal(line({ pattern: '(?<text>abc)' }, 'xxabc'), null);
});

test('정규식의 안전 검사: 문법, text 묶음, 묶음 이름, 역참조, 묶음의 되풀이, . 의 되풀이 셋, 끝없는 되풀이 13개, 길이', () => {
  const p = (x: string) => logPatternProblem(x);
  assert.equal(p('^(?<time>\\S+ \\S+) \\[(?<level>\\w+)\\] (?<text>.*)$'), null);
  assert.equal(p('^(?<time>[^\\]]+)\\]? ?(?:\\[(?<level>\\w+)\\])? (?<text>.*)$'), null, '? 는 묶음 뒤에 와도 된다');
  assert.equal(p('^(?<text>(?:ab){0,1}.*)$'), null, '{0,1} 은 되풀이가 아니다');
  assert.match(p('^(?<text>[a-')!, /not a valid regular expression/);
  assert.match(p('^(?<time>\\S+) (.*)$')!, /needs a named group text/);
  assert.match(p('^(?<when>\\S+) (?<text>.*)$')!, /named group when\. Named groups can only be time, level and text/);
  assert.match(p('^(?<time>\\w)\\1 (?<text>.*)$')!, /back references/);
  assert.match(p('^(?<time>\\w)\\k<time> (?<text>.*)$')!, /back references/);
  assert.match(p('^(?<text>(a+)+)$')!, /cannot repeat a group/);
  assert.match(p('^(?<text>(?:\\w+\\s?)*)$')!, /cannot repeat a group/);
  assert.match(p('^(?<text>(?:ab){2,})$')!, /cannot repeat a group/);
  assert.match(p('^(?<text>(ab|a)*)$')!, /cannot repeat a group/);
  assert.match(p('^(?<time>.*) (?<level>.*) (?<text>.*)$')!, /repeats \. with \* or \+ 3 times\. At most 2/);
  assert.equal(p('^(?<time>.*) (?<text>.*)$'), null);
  assert.equal(p('^[(.*)]+(?<text>.*)$'), null, '대괄호 안의 . 과 괄호는 글자다');
  assert.match(p(`^(?<text>${'a+'.repeat(13)})$`)!, /13 parts repeated/);
  assert.match(p(`^(?<text>${'a'.repeat(300)})$`)!, /characters\. The limit is 300/);
  assert.match(p('')!, /regular expression as text/);
});

test('형식의 검사: preset 과 pattern 가운데 하나, 모르는 칸, levels 의 값, name 의 길이', () => {
  assert.equal(logFormatProblem({ preset: 'iso', join: true }), null);
  assert.match(logFormatProblem({ preset: 'apache' })!, /Unknown preset "apache"\. The presets are iso, space-date, syslog, access, json/);
  assert.match(logFormatProblem({ preset: 'iso', pattern: '(?<text>.*)' })!, /either preset or pattern/);
  assert.match(logFormatProblem({})!, /either preset or pattern/);
  assert.match(logFormatProblem({ preset: 'iso', regex: 'x' })!, /unknown field regex/);
  assert.match(logFormatProblem({ preset: 'iso', ignoreCase: true })!, /ignoreCase .* only with pattern/);
  assert.match(logFormatProblem({ preset: 'iso', levels: { E: 'fatal' } })!, /levels\.E must be one of error, warn, info, debug/);
  assert.match(logFormatProblem({ preset: 'iso', levels: {} })!, /levels must have 1 to 50 words/);
  assert.match(logFormatProblem({ pattern: '(?<text>.*)', name: 'x'.repeat(41) })!, /name must be text of 1 to 40/);
  assert.match(logFormatProblem(null)!, /must be an object/);
  assert.equal(logCompile({ preset: 'nope' } as never), null);
});

test('이어 붙이기(join): 맞지 않는 줄은 윗줄의 항목에 붙고 거르기의 수준(eff)을 물려받는다. join 이 없으면 그대로다', () => {
  const raws = ['2026-12-09 10:00:00,1 [ERROR] boom', 'java.lang.IllegalStateException: x', '    at a.b(C.java:1)', '2026-12-09 10:00:01,1 [INFO] fine', '  trailing'];
  const joined = logParse(raws, { preset: 'space-date', join: true }).rows;
  assert.deepEqual(joined.map((r) => [r.cont, r.eff, r.level]), [[false, 'error', 'error'], [true, 'error', ''], [true, 'error', ''], [false, 'info', 'info'], [true, 'info', '']]);
  const plain = logParse(raws, { preset: 'space-date' }).rows;
  assert.deepEqual(plain.map((r) => [r.cont, r.eff]), [[false, 'error'], [false, ''], [false, ''], [false, 'info'], [false, '']]);
  const none = logParse(raws, null);
  assert.deepEqual([none.stoppedAt, none.rows.map((r) => r.text)], [-1, raws]);
  // 첫 줄이 맞지 않으면(파일의 앞이 잘림) 이어 붙일 곳이 없으니 그대로다
  assert.equal(logParse(['  at x', '2026-12-09 10:00:00 INFO a'], { preset: 'space-date', join: true }).rows[0].cont, false);
});

test('시간 한도: budget 을 넘으면 그 뒤의 줄은 형식으로 읽지 않고 그대로 두며 stoppedAt 에 그 차례를 적는다', () => {
  const raws = Array.from({ length: 1000 }, (_, i) => `2026-12-09 10:00:00 ERROR line ${i}`);
  let calls = 0;
  const out = logParse(raws, { preset: 'space-date' }, { now: () => (calls++ === 0 ? 0 : 5000), ms: 1000 });
  assert.equal(out.stoppedAt, 255);
  assert.equal(out.rows[254].level, 'error');
  assert.deepEqual([out.rows[255].level, out.rows[255].text, out.rows[999].time], ['', raws[255], '']);
});

test('설명서의 형식 예: preset 마다 든 줄은 그 preset 으로 읽히고 시각이 있다. 사용자 정규식의 예도 검사를 통과하고 그 줄들을 읽는다', () => {
  const manual = fs.readFileSync(new URL('../docs/manual.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const block = (title: string, lang: string) => {
    const at = manual.indexOf(`\n### ${title}\n`);
    assert.ok(at >= 0, title);
    const start = manual.indexOf(`\`\`\`${lang}\n`, at) + lang.length + 4;
    return manual.slice(start, manual.indexOf('\n```', start));
  };
  const seen: string[] = [];
  for (const preset of ['iso', 'space-date', 'syslog', 'access', 'json'] as const) {
    const lines = block(preset, 'text').split('\n');
    assert.ok(lines.length >= 2 && lines.length <= 3, preset);
    for (const raw of lines) {
      const got = line({ preset }, raw);
      assert.ok(got && got.time !== '' && got.text !== '', `${preset}: ${raw}`);
      seen.push(got.level);
    }
  }
  // syslog 의 첫 줄처럼 수준 낱말이 없는 줄은 수준이 비어 있다
  assert.deepEqual([...new Set(seen)].sort(), ['', 'error', 'info', 'warn']);
  const custom = block('A custom pattern', 'text').split('\n');
  const op = JSON.parse(block('A custom pattern', 'json'));
  assert.equal(logFormatProblem(op.input), null);
  assert.deepEqual(custom.map((raw) => line(op.input, raw)!.level), ['info', 'error']);
});
