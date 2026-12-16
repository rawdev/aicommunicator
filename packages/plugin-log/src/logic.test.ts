// 로그의 조작과 검사, AI 읽기, 선택 설명. 실제 코어 엔진과 격리 실행기(QuickJS)에 올려 돌린다. 파일은 add_file 과 같은 코어 경로로 넣는다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { StateSnapshot } from '@aic/plugin-sdk';
import { DEFAULT_LIMITS, Engine, pluginSnapshot, type PluginRunner } from '../../core/src/index.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { Manuals } from '../../core/src/manual/manual.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { log } from './load.ts';

type Step = { op: string; as?: string; input?: Record<string, unknown> };
const blank = () => world('sqlite::memory:', [log]);
const send = async (w: World, steps: Step[]) => w.apply(w.ai, await w.latest(), steps);
const snap = (w: World): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant), 'p1'));
const records = async (w: World, type: string) =>
  [...(await w.tx((t) => w.engine.history.view(t, w.ai.participant))).values()].filter((r) => r.type === type).map((r) => ({ id: r.id, ...(r.content as Record<string, any>) }) as Record<string, any>);
/** 읽기 글에서 플러그인이 쓴 부분. 앞의 머리 줄과 뒤의 메모함, 내 변경 목록은 코어가 빈 줄을 두고 붙인다. 플러그인의 글에는 빈 줄이 없다. */
const logText = async (w: World, scope?: string) => (await w.reads.readConcept(w.ai, scope ? { target: scope } : null)).text.split('\n\n')[1].trim();
const callExtra = (method: string, args: unknown[]) => runner.call(log, method as 'describe', args as []) as any;

const fileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-log-logic-'));
after(() => fs.rmSync(fileDir, { recursive: true, force: true }));
let fileCount = 0;
/** 바이트를 그 world 의 작업의 파일로 넣는다(AI 의 add_file, 화면의 addFile 과 같은 코어 경로). */
async function addFile(w: World, data: string | Uint8Array, name: string) {
  fileCount += 1;
  const p = path.join(fileDir, `${fileCount}.bin`);
  fs.writeFileSync(p, data);
  return (await new WorkFiles(w.engine, w.reads).add(w.ai, p, name)).file;
}

const APP_LOG = [
  '2026-12-09 10:00:00,120 [INFO] Server started on port 8080',
  '2026-12-09 10:00:02,004 [WARN] Slow query (812 ms)',
  '2026-12-09 10:00:03,512 [ERROR] Could not connect to the database',
  'java.net.ConnectException: Connection refused',
  '    at com.example.Db.open(Db.java:42)',
  '2026-12-09 10:00:04,000 [INFO] Retrying in 5 s',
].join('\n');

test('빈 로그: 읽기 글은 비었다고 하고 파일을 올리는 방법과 정하지 않은 형식을 알린다. describe 의 예는 모두 검사를 통과한다', async () => {
  const w = await blank();
  const text = await logText(w);
  assert.match(text, /^The log is empty\./);
  assert.match(text, /Format: not set\. The screen shows each line as it is/);
  assert.match(text, /add it with add_file, and send log\.load/);
  const d = callExtra('describe', []);
  assert.equal(d.id, 'aic.log');
  assert.deepEqual(d.operations.map((o: { op: string }) => o.op), ['log.load', 'line.append', 'format.set', 'format.clear', 'log.clear']);
  // 설명서의 형식 예가 실제로 통과한다
  for (const o of d.operations) for (const ex of o.example ?? []) if (ex.op === 'format.set') ok(await send(w, [ex]));
  await w.storage.close();
});

test('line.append: 줄바꿈이 든 글은 여러 줄이 되고 a 번호가 이어진다. chunk 하나에 100줄씩 담고, 마지막 chunk 를 먼저 채운다', async () => {
  const w = await blank();
  const r1 = ok(await send(w, [{ op: 'line.append', input: { lines: ['first', 'second\nthird\n'] } }]));
  assert.match(r1.summary, /Added 3 lines to the log lg1 \(a1 to a3\)\./);
  ok(await send(w, [{ op: 'line.append', input: { lines: Array.from({ length: 150 }, (_, i) => `x${i + 4}`) } }]));
  const chunks = (await records(w, 'chunk')).sort((a, b) => a.start - b.start);
  assert.deepEqual(chunks.map((c) => [c.id, c.start, c.lines.length]), [['lc1', 1, 100], ['lc2', 101, 53]]);
  assert.deepEqual(chunks[0].lines.slice(0, 4), ['first', 'second', 'third', 'x4']);
  const [l] = await records(w, 'log');
  assert.deepEqual([l.id, l.seq, l.file, l.format], ['lg1', 154, null, null]);
  const text = await logText(w);
  assert.match(text, /Lines added by the AI: 153 \(a1 to a153\) in 2 chunks \(lc1, lc2\)\. The last 50; read a chunk id as scope for all its lines:/);
  assert.match(text, /\na153 \| x153$/);
  // 좁혀 읽기: chunk 하나의 모든 줄
  const one = await logText(w, 'lc2');
  assert.match(one, /Chunk lc2: lines a101 to a153 that the AI added:\na101 \| x101/);
  assert.equal(one.split('\n').filter((x) => x.startsWith('a')).length, 53);
  await w.storage.close();
});

test('line.append 의 거절과 자르기: 빈 목록, 글이 아닌 값, 이 요청의 $이름과 같은 줄, 5000줄 넘음. 2000자 넘는 줄은 잘라 알린다', async () => {
  const w = await blank();
  fail(await send(w, [{ op: 'line.append', input: { lines: [] } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'line.append', input: { lines: [1, 2] } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'line.append', input: { text: 'x' } }]), 'INVALID_INPUT');
  const temp = fail(await send(w, [{ op: 'line.append', as: '$a', input: { lines: ['ok'] } }, { op: 'line.append', input: { lines: ['$a'] } }]), 'INVALID_INPUT');
  assert.match(temp.summary, /Line 1 is the same as \$a, a \$name of this request/);
  const many = fail(await send(w, [{ op: 'line.append', input: { lines: Array.from({ length: 5001 }, () => 'x') } }]), 'INVALID_INPUT');
  assert.match(many.summary, /more than 5,000 lines\. Send them in several requests/);
  const r = ok(await send(w, [{ op: 'line.append', input: { lines: ['y'.repeat(2500), 'short'] } }]));
  assert.match(r.summary, /1 line longer than 2,000 characters was cut/);
  const [c] = await records(w, 'chunk');
  assert.deepEqual(c.lines.map((x: string) => x.length), [2000, 5]);
  await w.storage.close();
});

test('AI 가 더한 줄은 마지막 20,000 줄만 남긴다. 오래된 chunk 부터 지우고 a 번호는 되돌아가지 않는다', async () => {
  const w = await blank();
  for (let k = 0; k < 4; k += 1) ok(await send(w, [{ op: 'line.append', input: { lines: Array.from({ length: 5000 }, (_, i) => `line ${k * 5000 + i + 1}`) } }]));
  const r = ok(await send(w, [{ op: 'line.append', input: { lines: Array.from({ length: 1234 }, (_, i) => `line ${20001 + i}`) } }]));
  assert.match(r.summary, /Dropped the oldest 1,234 added lines to keep the last 20,000 lines/);
  const chunks = (await records(w, 'chunk')).sort((a, b) => a.start - b.start);
  assert.equal(chunks.reduce((n, c) => n + c.lines.length, 0), 20000);
  assert.deepEqual([chunks[0].start, chunks[0].lines[0]], [1235, 'line 1235']);
  const last = chunks[chunks.length - 1];
  assert.equal(last.start + last.lines.length - 1, 21234);
  await w.storage.close();
});

test('format.set: preset 으로 정하면 읽기 글이 시각, 수준, 글로 나누어 적고, 이어 붙는 줄을 표시한다. 같은 형식은 바꾸지 않는다', async () => {
  const w = await blank();
  ok(await send(w, [{ op: 'line.append', input: { lines: APP_LOG } }]));
  const before = await logText(w);
  assert.match(before, /\na3 \| 2026-12-09 10:00:03,512 \[ERROR\] Could not connect to the database\n/);
  const r = ok(await send(w, [{ op: 'format.set', input: { preset: 'space-date', join: true } }]));
  assert.match(r.summary, /Set the format of the log lg1 to preset space-date, lines that do not match join the line above\. The screen reads all lines again\. 4 of the last 6 added lines match it\./);
  const text = await logText(w);
  assert.match(text, /Format: preset space-date, lines that do not match join the line above\./);
  assert.match(text, /\na3 \| 2026-12-09 10:00:03,512 \| error \| Could not connect to the database\na4 \| \(joins the line above\) \| java\.net\.ConnectException: Connection refused\n/);
  const same = ok(await send(w, [{ op: 'format.set', input: { preset: 'space-date', join: true } }]));
  assert.match(same.summary, /already .* Nothing changed/);
  const [l] = await records(w, 'log');
  assert.deepEqual(l.format, { preset: 'space-date', join: true });
  // join: false 와 ignoreCase: false 는 저장하지 않는다
  ok(await send(w, [{ op: 'format.set', input: { preset: 'space-date', join: false } }]));
  assert.deepEqual((await records(w, 'log'))[0].format, { preset: 'space-date' });
  const cleared = ok(await send(w, [{ op: 'format.clear', input: {} }]));
  assert.match(cleared.summary, /Cleared the format of the log lg1 \(it was space-date\)/);
  assert.match(await logText(w), /Format: not set/);
  await w.storage.close();
});

test('format.set 의 거절: 모르는 preset, 틀린 정규식, text 묶음 없음, 묶음의 되풀이, 역참조, 틀린 levels. 고칠 것을 적는다', async () => {
  const w = await blank();
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ preset: 'apache' }, /Unknown preset "apache"\. The presets are iso, space-date, syslog, access, json/],
    [{ pattern: '^(?<text>[a-' }, /pattern is not a valid regular expression/],
    [{ pattern: '^(?<time>\\S+) (.*)$' }, /needs a named group text/],
    [{ pattern: '^(?<text>(a+)+)$' }, /cannot repeat a group/],
    [{ pattern: '^(?<time>\\w)\\1(?<text>.*)$' }, /back references/],
    [{ pattern: '^(?<time>.*) (?<level>.*) (?<text>.*)$' }, /At most 2 are allowed/],
    [{ preset: 'iso', levels: { E: 'bad' } }, /levels\.E must be one of error, warn, info, debug/],
    [{ preset: 'iso', regex: 'x' }, /unknown field regex/],
  ];
  for (const [input, why] of cases) assert.match(fail(await send(w, [{ op: 'format.set', input }]), 'INVALID_INPUT').summary, why, JSON.stringify(input));
  assert.equal((await records(w, 'log')).length, 0, '거절된 조작은 아무것도 남기지 않는다');
  await w.storage.close();
});

test('format.set: 검사를 통과해도 시험 줄에서 되짚기가 너무 많은 정규식은 실행기의 시간 한도에 걸려 거절된다(RESOURCE_LIMIT)', async () => {
  const w = await blank();
  // 끝나지 않는 호출이 멈추는 것만 보므로 기본 한도(10초)를 기다리지 않는다. 같은 저장 위에 시간 한도를 1초로 줄인 실행기의 엔진을 둔다
  const quick = Object.create(runner) as PluginRunner;
  quick.call = (plugin, fn, args, limits = { ...DEFAULT_LIMITS, timeoutMs: 1000 }) => runner.call(plugin, fn, args, limits);
  const engine = new Engine(w.storage, quick, new Map([[log.manifest.id, log]]));
  // 묶음을 되풀이하지 않고 . 도 없지만 \S* 넷이 같은 글자를 두고 다툰다. 1000자의 시험 줄에서 n^4 로 되짚는다
  const slow = fail(await engine.apply(w.ai, { requestId: 'slow-regex', base: await w.latest(), steps: [{ op: 'format.set', input: { pattern: '^(?<text>\\S*\\S*\\S*\\S*!)' } }] }), 'RESOURCE_LIMIT');
  assert.match(slow.summary, /interrupted|limit/i);
  assert.equal((await records(w, 'log')).length, 0);
  // 보통의 사용자 정규식은 그대로 저장된다
  ok(await send(w, [{ op: 'format.set', input: { pattern: '^(?<time>\\S+ \\S+) \\[(?<level>\\w+)\\] (?<text>.*)$', name: 'Bracket level' } }]));
  assert.deepEqual((await records(w, 'log'))[0].format, { pattern: '^(?<time>\\S+ \\S+) \\[(?<level>\\w+)\\] (?<text>.*)$', name: 'Bracket level' });
  await w.storage.close();
});

test('log.load: 작업의 글 파일을 보이고 앞에 더한 줄을 지운다. 읽기 글은 파일의 앞줄(f 번호)과 화면이 보낸 끝 줄을 적는다', async () => {
  const w = await blank();
  ok(await send(w, [{ op: 'line.append', input: { lines: ['old 1', 'old 2'] } }, { op: 'format.set', input: { preset: 'space-date', join: true } }]));
  const f = await addFile(w, `${APP_LOG}\n`, 'app.log');
  const r = ok(await send(w, [{ op: 'log.load', input: { file: f.id, lines: 48213, tail: ['2026-12-09 23:59:58,000 [INFO] almost done', '2026-12-09 23:59:59,000 [ERROR] crashed'] } }]));
  assert.match(r.summary, new RegExp(`Loaded ${f.id} \\("app\\.log", 48,213 lines\\) into the log lg1\\. Removed 2 lines added before\\. The screen shows the last 20,000 lines\\. The format stays space-date\\.`));
  assert.equal((await records(w, 'chunk')).length, 0);
  const text = await logText(w);
  assert.match(text, new RegExp(`File: ${f.id} "app\\.log", \\d+ bytes, text/plain; charset=utf-8\\. 48,213 lines; the screen shows the last 20,000\\.`));
  assert.match(text, /The first 6 lines of the file:\nf1 \| 2026-12-09 10:00:00,120 \| info \| Server started on port 8080\n/);
  assert.match(text, /\nf5 \| \(joins the line above\) \|     at com\.example\.Db\.open\(Db\.java:42\)\n/);
  assert.match(text, /The last 2 lines of the file, as the screen read them when the person opened it:\nf48212 \| 2026-12-09 23:59:58,000 \| info \| almost done\nf48213 \| 2026-12-09 23:59:59,000 \| error \| crashed\n/);
  assert.match(text, /Lines added by the AI: none\./);
  // json 은 화면이 파일을 읽을 수 있게 파일의 사실을 싣는다
  const json = (await w.reads.readConcept(w.ai)).body as Record<string, any>;
  assert.deepEqual([json.log, json.file.id, json.file.fileName, json.file.kind, json.lines, json.chunks], ['lg1', f.id, 'app.log', 'text', 48213, []]);
  await w.storage.close();
});

test('log.load 의 거절: 파일 id 가 아니거나 이 작업에 없는 파일, 그림 파일, 모르는 칸, 틀린 줄 수', async () => {
  const w = await blank();
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a1a9f3ed0000000049454e44ae426082', 'hex');
  const pic = await addFile(w, png, 'dot.png');
  const txt = await addFile(w, 'a\nb\n', 'a.txt');
  assert.match(fail(await send(w, [{ op: 'log.load', input: { file: 'app.log' } }]), 'INVALID_INPUT').summary, /file is the id of a work file such as file-3/);
  assert.match(fail(await send(w, [{ op: 'log.load', input: { file: 'file-99' } }]), 'TARGET_NOT_FOUND').summary, /file-99 is not a file of this work\. Copy the log file into this screen's folder/);
  assert.match(fail(await send(w, [{ op: 'log.load', input: { file: pic.id } }]), 'INVALID_INPUT').summary, /is a picture\. The log shows text files/);
  fail(await send(w, [{ op: 'log.load', input: { file: txt.id, path: 'x' } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'log.load', input: { file: txt.id, lines: -1 } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'log.load', input: { file: txt.id, tail: 'x' } }]), 'INVALID_INPUT');
  ok(await send(w, [{ op: 'log.load', input: { file: txt.id } }]));
  assert.match(await logText(w), /The line count was not given\./);
  await w.storage.close();
});

test('큰 파일: 논리는 앞 20,000자만 받으므로 잘렸을 수 있는 마지막 줄을 빼고 앞 40줄을 적으며, 나머지는 파일을 직접 읽거나 사람에게 고르게 하라고 한다', async () => {
  const w = await blank();
  const big = Array.from({ length: 3000 }, (_, i) => `2026-12-09T10:00:00Z INFO request ${i + 1} ok`).join('\n');
  const f = await addFile(w, big, 'big.log');
  ok(await send(w, [{ op: 'log.load', input: { file: f.id, lines: 3000 } }, { op: 'format.set', input: { preset: 'iso' } }]));
  const text = await logText(w);
  assert.match(text, /The first 40 lines of the file \(plugins get only the first 20,000 characters of a file; for later lines read the file itself, or ask the person to select lines on the screen\):/);
  assert.match(text, /\nf40 \| 2026-12-09T10:00:00Z \| info \| request 40 ok\n/);
  assert.doesNotMatch(text, /\nf41 \|/);
  await w.storage.close();
});

test('log.clear: 파일과 더한 줄을 지우고 형식은 남긴다. 그 뒤 더한 줄의 a 번호는 이어진다', async () => {
  const w = await blank();
  const f = await addFile(w, APP_LOG, 'app.log');
  ok(await send(w, [{ op: 'log.load', input: { file: f.id } }, { op: 'line.append', input: { lines: ['a', 'b'] } }, { op: 'format.set', input: { preset: 'iso' } }]));
  const r = ok(await send(w, [{ op: 'log.clear', input: {} }]));
  assert.match(r.summary, new RegExp(`Cleared the log lg1\\. It no longer shows ${f.id}, which stays in the work's files\\. Removed 2 added lines\\. The format stays iso\\.`));
  const [l] = await records(w, 'log');
  assert.deepEqual([l.file, l.lines, l.tail, l.format, l.seq], [null, null, null, { preset: 'iso' }, 3]);
  assert.equal((await records(w, 'chunk')).length, 0);
  assert.match(ok(await send(w, [{ op: 'log.clear', input: {} }])).summary, /already empty\. Nothing changed/);
  assert.match(ok(await send(w, [{ op: 'line.append', input: { lines: 'c' } }])).summary, /\(a3\)/);
  await w.storage.close();
});

test('describeSelection: 고른 파일 줄과 더한 줄을 지금 형식으로 적는다. 파일이 바뀌거나 지워진 줄은 gone 으로 적고 그때의 글을 보인다', async () => {
  const w = await blank();
  const f = await addFile(w, APP_LOG, 'app.log');
  const r = ok(await send(w, [{ op: 'log.load', input: { file: f.id } }, { op: 'line.append', input: { lines: ['2026-12-09 10:01:00,000 [ERROR] added by AI'] } }, { op: 'format.set', input: { preset: 'space-date' } }]));
  const describe = async (selection: unknown) => {
    const s = await snap(w);
    return callExtra('describeSelection', [{ ...s, files: { [f.id]: { kind: 'text', mediaType: 'text/plain; charset=utf-8', bytes: 10, fileName: 'app.log', large: false, originalRemoved: false } } }, { selection, redrawn: null, current: 'h9' }]);
  };
  const sel = {
    format: 'aic.log/selection-1',
    rev: r.revision,
    file: f.id,
    lines: [
      { ref: 'f3', raw: '2026-12-09 10:00:03,512 [ERROR] Could not connect to the database', rec: 'lg1' },
      { ref: 'a1', raw: '2026-12-09 10:01:00,000 [ERROR] added by AI', rec: 'lc1' },
    ],
    more: 2,
  };
  const d = await describe(sel);
  assert.match(d.text, new RegExp(`^Revision when selected: ${r.revision}\\. Something changed after that \\(now h9\\)\\.`));
  assert.match(d.text, /Selected lines \(4\), read with the current format \(space-date\)/);
  assert.match(d.text, /\n- f3 \| 2026-12-09 10:00:03,512 \| error \| Could not connect to the database\n- a1 \| 2026-12-09 10:01:00,000 \| error \| added by AI\n/);
  assert.match(d.text, /2 more lines were selected but not sent, because the selection is too large/);
  assert.match(d.text, /More than one line is selected/);
  assert.deepEqual([d.targets.sort(), d.gone], [['lc1', 'lg1'], []]);
  ok(await send(w, [{ op: 'log.clear', input: {} }]));
  const after = await describe(sel);
  assert.match(after.text, /\n- f3 \(gone: the log no longer shows a file\)\. It was: 2026-12-09 10:00:03,512 \[ERROR\] Could not connect to the database\n/);
  assert.match(after.text, /\n- a1 \(gone: the added lines were cleared or dropped to keep the last 20,000\)\. It was: /);
  assert.deepEqual([after.targets, after.gone.sort()], [[], ['lc1', 'lg1']]);
  // 모양이 틀린 선택
  assert.equal(callExtra('describeSelection', [{ records: {} }, { selection: { format: 'aic.log/selection-1', rev: 'h1', file: null, lines: [{ ref: 'x1', raw: '' }] } }]).error, 'INVALID_INPUT');
  assert.equal(callExtra('describeSelection', [{ records: {} }, { selection: { format: 'aic.tree/selection-1' } }]).error, 'INVALID_INPUT');
  await w.storage.close();
});

test('validate: 로그 record 는 하나이고, chunk 는 1~100줄, 틀린 형식은 저장되지 않는다', () => {
  const lg = (id: string, content: Record<string, unknown>) => ({ id, type: 'log', owner: 'p1', content: { format: null, file: null, lines: null, tail: null, seq: 1, ...content } });
  const two = callExtra('validate', [{ records: { lg1: lg('lg1', {}), lg2: lg('lg2', {}) } }, ['lg2']]);
  assert.deepEqual(two.map((v: { code: string }) => v.code), ['one_log']);
  const bad = callExtra('validate', [{ records: { lg1: lg('lg1', { format: { preset: 'nope' }, seq: 0 }), lc1: { id: 'lc1', type: 'chunk', owner: 'p1', content: { start: 1, lines: [] } } } }, ['lg1', 'lc1']]);
  assert.deepEqual(bad.map((v: { code: string }) => v.code), ['bad_format', 'bad_seq', 'bad_chunk']);
});

test('interpretSelection 과 resolveTarget: 더한 줄의 글이 든 chunk 를 후보로 내고 record 의 이름표를 준다', async () => {
  const w = await blank();
  ok(await send(w, [{ op: 'line.append', input: { lines: ['alpha', 'database down'] } }]));
  const s = await snap(w);
  assert.deepEqual(callExtra('interpretSelection', [s, { text: 'database', targets: [] }]).candidates.map((c: { id: string }) => c.id), ['lc1']);
  assert.deepEqual(callExtra('interpretSelection', [s, { text: '', targets: [] }]).candidates, []);
  assert.equal(callExtra('resolveTarget', [s, { id: 'lc1' }]).label, 'Added lines lc1: a1 to a2');
  assert.equal(callExtra('resolveTarget', [s, { id: 'lg1' }]).label, 'Log lg1, format not set');
  assert.equal(callExtra('resolveTarget', [s, { id: 'zz' }]).found, false);
  await w.storage.close();
});

test('설명서와 예제: 코어가 manifest 의 설명서와 예제 둘을 읽는다. 예제는 이 플러그인만 쓰고 사람의 말과 선택이 들어 있다', async () => {
  const w = await blank();
  const manuals = new Manuals(w.engine);
  const r = manuals.manual('aic.log');
  assert.equal(r.problem, undefined);
  assert.match(r.manual ?? '', /^# Log manual/);
  assert.deepEqual(r.samples.map((s) => [s.id, s.problem, s.missing]), [['server-log', undefined, []], ['migration-steps', undefined, []]]);
  const server = manuals.sample('aic.log', 'server-log');
  assert.deepEqual(server.data.plugins.map((p) => [p.package, p.version]), [['aic.log', '0.1.0']]);
  assert.match(server.text, /These lines are part of the error above/);
  assert.match(manuals.sample('aic.log', 'migration-steps').text, /Retry only these two/);
  await w.storage.close();
});
