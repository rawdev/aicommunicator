// aic usage 의 시험(rawdev 2026-12-09, usage.ts). 기록을 합친 값(도구마다, 연산마다, 작업마다), --days 와 --work 로 고르기, 적는 줄, 그리고 명령을
// 부른 모양을 본다. 코어를 켜지 않고 데이터 폴더에 기록 파일을 직접 쓴다. 켠 코어가 적은 파일은 tests/e2e/tool-usage.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toolUsageFile, toolUsageFixedFile, type ToolUsageFixed, type ToolUsageRecord } from '../../core/src/mcp/tool-usage.ts';
import { layout } from './paths.ts';
import { summarizeToolUsage, toolUsageSummary, USAGE_NOTE, USAGE_WIRE_NOTE, usageLines } from './usage.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aic-usage-cli-'));
const NOW = Date.parse('2026-12-09T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

const RECORDS: ToolUsageRecord[] = [
  { at: ago(0.1), tool: 'apply_operation', work: 'doc-1', app: 'claude-code', error: false, in_chars: 900, out_chars: 300, ops: [{ op: 'core.memo.update', n: 2, in_chars: 800 }, { op: 'node.add', n: 1, in_chars: 50 }] },
  { at: ago(0.2), tool: 'apply_operation', work: 'doc-2', app: 'codex-mcp-client', error: true, in_chars: 400, out_chars: 100, ops: [{ op: 'core.memo.update', n: 1, in_chars: 350 }] },
  { at: ago(1.5), tool: 'read_memos', work: 'doc-1', error: false, in_chars: 30, out_chars: 9000 },
  { at: ago(2), tool: 'read_memos', work: 'doc-1', error: false, in_chars: 30, out_chars: 1001 },
  { at: ago(3), tool: 'read_image', work: 'doc-2', error: false, in_chars: 40, out_chars: 60, out_images: 2, out_image_chars: 50_000 },
  { at: ago(3), tool: 'list_documents', error: false, in_chars: 2, out_chars: 500 },
  // 7일보다 오래된 것
  { at: ago(8), tool: 'read_changes', work: 'doc-1', error: false, in_chars: 20, out_chars: 40_000 },
];
const FIXED: ToolUsageFixed = {
  at: ago(0.5),
  instructions_chars: 36_923,
  tools_list_chars: 122_116,
  tools: [
    { name: 'read_changes', chars: 38_422, description_chars: 37_129 },
    { name: 'import_data', chars: 7_398, description_chars: 3_956 },
  ],
};

test('합계: 도구마다, 연산마다, 작업마다 더하고 큰 것이 앞이다. --days 밖과 다른 작업은 빠진다', () => {
  const s = summarizeToolUsage(RECORDS, { file: 'f', days: 7, now: NOW, fixed: FIXED });
  assert.equal(s.since, ago(7));
  assert.deepEqual(s.totals, { calls: 6, in_chars: 1402, out_chars: 10_961, errors: 1, out_images: 2, out_image_chars: 50_000, wire_calls: 0, wire_in_chars: 0, escaped_chars: 0 });
  assert.deepEqual(
    s.tools.map((t) => [t.tool, t.calls, t.in_chars, t.out_chars, t.avg_out_chars, t.errors]),
    [
      ['read_memos', 2, 60, 10_001, 5001, 0],
      ['apply_operation', 2, 1300, 400, 200, 1],
      ['list_documents', 1, 2, 500, 500, 0],
      ['read_image', 1, 40, 60, 60, 0],
    ],
    '들고 난 글자 수의 합 차례이고 평균은 반올림한다',
  );
  assert.deepEqual(s.ops, [
    { op: 'core.memo.update', calls: 3, in_chars: 1150 },
    { op: 'node.add', calls: 1, in_chars: 50 },
  ]);
  assert.deepEqual(s.works, [
    { work: 'doc-1', calls: 3, chars: 11_261 },
    { work: 'doc-2', calls: 2, chars: 600 },
  ]);
  assert.equal(s.recorded, true);
  assert.equal(s.fixed, FIXED);

  // --days: 열흘이면 오래된 read_changes 가 들고, 하루면 오늘의 둘만이다
  assert.equal(summarizeToolUsage(RECORDS, { file: 'f', days: 10, now: NOW }).totals.calls, 7);
  const day = summarizeToolUsage(RECORDS, { file: 'f', days: 1, now: NOW });
  assert.deepEqual(day.tools.map((t) => t.tool), ['apply_operation']);
  assert.equal(day.totals.calls, 2);
  // --work: 그 작업의 호출만이고 작업 없는 호출(list_documents)은 빠진다
  const one = summarizeToolUsage(RECORDS, { file: 'f', days: 7, work: 'doc-2', now: NOW });
  assert.deepEqual(one.tools.map((t) => t.tool), ['apply_operation', 'read_image']);
  assert.deepEqual(one.ops, [{ op: 'core.memo.update', calls: 1, in_chars: 350 }]);
  assert.deepEqual(one.works, [{ work: 'doc-2', calls: 2, chars: 600 }]);
  assert.equal(one.work, 'doc-2');
  assert.equal(summarizeToolUsage(RECORDS, { file: 'f', days: 7, work: 'doc-9', now: NOW }).totals.calls, 0);
});

test('적는 줄: 고정 크기, 도구 표, 그림, 연산, 작업, 끝의 안내. 기록이 없거나 그 기간에 없으면 그렇게 적는다', () => {
  const lines = usageLines(summarizeToolUsage(RECORDS, { file: 'f', days: 7, now: NOW, fixed: FIXED }));
  const text = lines.join('\n');
  assert.equal(lines[0], `Fixed cost: in the AI's context in every conversation (measured when the core started, ${FIXED.at})`);
  assert.ok(lines.includes('  Server instructions: 36,923 chars'));
  assert.ok(lines.includes('  Tool list (tools/list): 122,116 chars for 2 tools'));
  assert.match(text, /\n {4}read_changes +38,422 +37,129\n/);
  assert.ok(lines.includes(`Tool calls in the last 7 days (since ${ago(7)}): 6 calls, 1,402 chars in, 10,961 chars out, 1 error(s)`));
  assert.match(text, /\n {2}tool +calls +in chars +out chars +avg out +errors\n {2}read_memos +2 +60 +10,001 +5,001 +0\n/);
  assert.ok(lines.includes('Images in replies: 2 (50,000 base64 chars, not counted in out chars)'));
  assert.match(text, /\n {2}core\.memo\.update +3 +1,150\n {2}node\.add +1 +50\n/);
  assert.match(text, /Works by chars in \+ out:\n {2}work +calls +chars in\+out\n {2}doc-1 +3 +11,261\n {2}doc-2 +2 +600\n/);
  assert.equal(lines.at(-1), USAGE_NOTE);
  for (const l of lines) assert.equal(l, l.trimEnd(), '줄 끝에 빈칸이 없다');

  const none = usageLines(summarizeToolUsage([], { file: '/d/tool-usage.jsonl', days: 7, now: NOW })).join('\n');
  assert.match(none, /^Fixed cost: not measured yet\. The core measures it each time it starts\.\n/);
  assert.match(none, /No tool calls are recorded yet \(\/d\/tool-usage\.jsonl\)\. The core records the size of every MCP tool call there, unless AIC_NO_TOOL_USAGE is set\./);
  const old = usageLines(summarizeToolUsage(RECORDS, { file: 'f', days: 1, work: 'doc-9', now: NOW })).join('\n');
  assert.match(old, /No tool calls in the last day \(since .*\), work doc-9\./);

  // 작업이 많으면 열 개만 보인다
  const many = Array.from({ length: 12 }, (_, i): ToolUsageRecord => ({ at: ago(0), tool: 'read_concept', work: `doc-${i + 1}`, error: false, in_chars: 1, out_chars: 100 + i }));
  const top = usageLines(summarizeToolUsage(many, { file: 'f', days: 7, now: NOW })).join('\n');
  assert.match(top, /Works \(top 10\) by chars in \+ out:/);
  assert.ok(top.includes('  doc-12 ') && top.includes('  doc-3 ') && !top.includes('  doc-2 ') && !top.includes('  doc-1 '));
});

test('aic usage: 데이터 폴더의 파일만 읽는다(코어를 켜지 않는다). --json, --work, 잘못된 --days', { timeout: 60_000 }, () => {
  const l = layout(here);
  const aic = (...args: string[]) => spawnSync(process.execPath, [...l.nodeArgs, ...args], { encoding: 'utf8', cwd: os.tmpdir() });
  const data = tmp();
  const empty = aic('usage', '--data', data);
  assert.equal(empty.status, 0, empty.stderr);
  assert.ok(empty.stdout.includes(`No tool calls are recorded yet (${toolUsageFile(data)})`), empty.stdout);
  assert.equal(fs.existsSync(path.join(data, 'run.json')), false, '코어를 켜지 않았다');
  assert.deepEqual(fs.readdirSync(data), [], '아무 파일도 만들지 않는다');

  // 진짜 시계로 고른다. 오래된 줄 하나는 빠진다
  const now = Date.now();
  const rows = RECORDS.map((r) => ({ ...r, at: new Date(now - (NOW - Date.parse(r.at))).toISOString() }));
  fs.writeFileSync(toolUsageFile(data), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n{"broken\n`);
  fs.writeFileSync(toolUsageFixedFile(data), JSON.stringify(FIXED));
  const text = aic('usage', '--data', data);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /Tool calls in the last 7 days \(since .*\): 6 calls, 1,402 chars in, 10,961 chars out, 1 error\(s\)\n/);
  assert.match(text.stdout, /Server instructions: 36,923 chars/);
  assert.ok(text.stdout.trimEnd().endsWith(USAGE_NOTE));

  const json = aic('usage', '--data', data, '--json', '--days', '10', '--work', 'doc-1');
  assert.equal(json.status, 0, json.stderr);
  const parsed = JSON.parse(json.stdout) as ReturnType<typeof toolUsageSummary>;
  assert.equal(parsed.days, 10);
  assert.equal(parsed.work, 'doc-1');
  assert.deepEqual(parsed.totals, { calls: 4, in_chars: 980, out_chars: 50_301, errors: 0, out_images: 0, out_image_chars: 0, wire_calls: 0, wire_in_chars: 0, escaped_chars: 0 });
  assert.deepEqual(parsed.fixed, FIXED);
  assert.equal(parsed.file, toolUsageFile(data));

  for (const bad of ['0', '-1', 'abc']) {
    const r = aic('usage', '--data', data, `--days=${bad}`);
    assert.equal(r.status, 2, `${bad}: ${r.stdout}`);
    assert.match(r.stderr, /--days must be a positive number of days/);
  }
  assert.match(aic('help').stdout, /\n {2}aic usage \[--days <N>\] \[--work <id>\] \[--json\]\n/);
  assert.match(aic('help').stdout, /AIC_NO_TOOL_USAGE=1 turns\s+recording off/);
  assert.match(aic('help').stdout, /how many characters arrived as \\uXXXX\s+escapes; escapes may come from the AI or from the chat app's own JSON encoder/);
});

test('도착한 날 글 크기: 잰 기록이 있으면 wire in 과 escaped 칸을 더하고, \\uXXXX 가 있으면 한 줄로 알린다. 잰 호출이 없는 도구는 - 이다', () => {
  const wired: ToolUsageRecord[] = [
    { at: ago(0.1), tool: 'apply_operation', work: 'doc-1', error: false, in_chars: 100, out_chars: 50, wire_in_chars: 150, escaped_chars: 10 },
    { at: ago(0.2), tool: 'apply_operation', work: 'doc-1', error: false, in_chars: 40, out_chars: 50, wire_in_chars: 40, escaped_chars: 0 },
    // 옛 기록(날 글 크기가 없다)
    { at: ago(0.3), tool: 'apply_operation', work: 'doc-1', error: false, in_chars: 30, out_chars: 50 },
    { at: ago(0.4), tool: 'read_concept', work: 'doc-1', error: false, in_chars: 20, out_chars: 900 },
  ];
  const s = summarizeToolUsage(wired, { file: 'f', days: 7, now: NOW });
  assert.deepEqual([s.totals.wire_calls, s.totals.wire_in_chars, s.totals.escaped_chars], [2, 190, 10]);
  assert.deepEqual(
    s.tools.map((t) => [t.tool, t.wire_calls, t.wire_in_chars, t.escaped_chars]),
    [
      ['read_concept', 0, 0, 0],
      ['apply_operation', 2, 190, 10],
    ],
  );
  const lines = usageLines(s);
  const text = lines.join('\n');
  assert.match(text, /\n {2}tool +calls +in chars +wire in +escaped +out chars +avg out +errors\n {2}read_concept +1 +20 +- +- +900 +900 +0\n {2}apply_operation +3 +170 +190 +10 +150 +50 +0\n/);
  assert.ok(lines.includes('Arguments as they arrived (wire in), measured for 2 of 4 calls: 190 chars'));
  assert.ok(lines.includes('10 chars arrived as \\uXXXX escapes (about 6 chars each instead of 1). Ask the AI to write non-ASCII text such as Korean as is.'));
  assert.ok(lines.includes(USAGE_WIRE_NOTE));
  assert.equal(lines.at(-1), USAGE_NOTE);
  for (const l of lines) assert.equal(l, l.trimEnd(), '줄 끝에 빈칸이 없다');
  // \uXXXX 가 없으면 없다고 적는다
  const none = usageLines(summarizeToolUsage(wired.slice(1), { file: 'f', days: 7, now: NOW }));
  assert.ok(none.includes('No chars arrived as \\uXXXX escapes.'));
  assert.ok(!none.join('\n').includes('Ask the AI'));
});
