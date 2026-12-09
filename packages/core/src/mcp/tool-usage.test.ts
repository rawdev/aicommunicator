// 도구 호출의 글자 수 기록(rawdev 2026-12-09, tool-usage.ts). 한 줄의 모양, 내용이 새지 않는 것, 파일 크기 한도, 환경 변수로 끄기, 쓰지 못해도
// 던지지 않는 것, 고정 크기 재기, 메모리의 코어에서 MCP 도구를 불렀을 때 적히는 줄을 본다. 켠 코어의 파일과 aic usage 의 합계는
// tests/e2e/tool-usage.test.ts 에 있다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { Generations } from '../generation/generation.ts';
import { Links } from '../link/links.ts';
import { Switches } from '../switch/switch.ts';
import { world } from '../../../../tests/conformance/helpers.ts';
import { buildMcpServer } from './mcp.ts';
import {
  measureMcpServer,
  readToolUsage,
  readToolUsageFixed,
  toolCallRecord,
  toolUsageAppName,
  toolUsageFile,
  toolUsageFixedFile,
  toolUsageForcedOff,
  ToolUsageLog,
  type ToolUsageRecord,
} from './tool-usage.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aic-tool-usage-'));
/** 기록에 나오면 안 되는 글. 인자, 답, 연산의 input 에 넣는다. */
const SECRET = 'ZEBRA-7731-비밀메모';
const AT = '2026-12-09T01:02:03.000Z';

test('한 호출의 기록: 이름, 작업 id, 앱 이름, 글자 수만 적고 인자와 답의 내용은 적지 않는다. tip 은 들지 않고 그림은 따로 센다', () => {
  const steps = [
    { op: 'core.memo.add', as: '$m', input: { text: `${SECRET} 하나` } },
    { op: 'core.memo.update', input: { memo: 'memo1', text: `${SECRET} 둘` } },
    { op: 'core.memo.update', input: { memo: 'memo2', text: SECRET } },
    { op: '<script>alert(1)</script>', input: { text: SECRET } },
  ];
  const args = { document: 'doc-1', request_id: 'r1', base_revision: 'h1', steps, human_words: SECRET, tip: `팁 ${SECRET} ${'x'.repeat(500)}` };
  const reply = { content: [{ type: 'text', text: `{"ok": true, "said": "${SECRET}"}` }, { type: 'image', data: 'QUJD'.repeat(10), mimeType: 'image/png' }, { type: 'text', text: SECRET }] };
  const r = toolCallRecord({ at: AT, tool: 'apply_operation', args, out: reply, work: 'doc-1', app: 'Claude Code' });
  const { tip: _tip, ...rest } = args;
  assert.deepEqual(r, {
    at: AT,
    tool: 'apply_operation',
    work: 'doc-1',
    app: 'claude-code',
    error: false,
    in_chars: JSON.stringify(rest).length,
    out_chars: reply.content[0].text!.length + SECRET.length,
    out_images: 1,
    out_image_chars: 40,
    ops: [
      { op: 'core.memo.add', n: 1, in_chars: JSON.stringify(steps[0]).length },
      { op: 'core.memo.update', n: 2, in_chars: JSON.stringify(steps[1]).length + JSON.stringify(steps[2]).length },
      { op: '(other)', n: 1, in_chars: JSON.stringify(steps[3]).length },
    ],
  });
  const line = JSON.stringify(r);
  assert.ok(!line.includes(SECRET) && !line.includes('ZEBRA'), '인자와 답의 글이 없다');
  assert.ok(!line.includes('script') && !line.includes('memo1') && !line.includes('h1'), '연산의 이름이 아닌 것과 값은 없다');
});

test('거절과 오류: 던진 것, isError, { ok: false } 답은 error 이다. 앱 이름과 작업 id 는 모양이 맞을 때만 적는다', () => {
  const thrown = toolCallRecord({ at: AT, tool: 'read_concept', args: { document: SECRET }, thrown: new Error('부서짐') });
  assert.equal(thrown.error, true);
  assert.equal(thrown.out_chars, '부서짐'.length, 'SDK 가 보내는 글은 던진 것의 message 다');
  assert.equal(toolCallRecord({ at: AT, tool: 't', args: {}, out: { content: [{ type: 'text', text: 'x' }], isError: true } }).error, true);
  const refused = JSON.stringify({ ok: false, error: 'STALE_BASE', summary: SECRET }, null, 1);
  assert.equal(toolCallRecord({ at: AT, tool: 't', args: {}, out: { content: [{ type: 'text', text: refused }] } }).error, true);
  assert.equal(toolCallRecord({ at: AT, tool: 't', args: {}, out: { content: [{ type: 'text', text: '{\n "ok": true\n}' }] } }).error, false);
  assert.equal(toolCallRecord({ at: AT, tool: 't', args: {}, out: { content: [{ type: 'text', text: 'ok: false 로 시작하지 않는 글' }] } }).error, false);

  assert.equal(toolUsageAppName('Claude Desktop'), 'claude-desktop');
  assert.equal(toolUsageAppName('codex-mcp-client'), 'codex-mcp-client');
  assert.equal(toolUsageAppName('  '), undefined);
  assert.equal(toolUsageAppName(7), undefined);
  assert.equal(toolUsageAppName('x'.repeat(100))?.length, 40);
  assert.equal(toolCallRecord({ at: AT, tool: 't', args: {}, out: {}, work: 's1~doc-2' }).work, 's1~doc-2', '다른 저장소의 작업 id');
  assert.equal(toolCallRecord({ at: AT, tool: 't', args: {}, out: {}, work: `doc ${SECRET}` }).work, undefined, 'id 모양이 아니면 적지 않는다');
  assert.equal(toolCallRecord({ at: AT, tool: 't', args: {}, out: {} }).app, undefined);

  // 연산 이름이 많으면 (other) 하나로 모은다. 이름 목록이 한 줄을 끝없이 키우지 않게 한다
  const many = Array.from({ length: 60 }, (_, i) => ({ op: `p.op${i}`, input: {} }));
  const ops = toolCallRecord({ at: AT, tool: 'apply_operation', args: { steps: many }, out: {} }).ops!;
  assert.equal(ops.length, 51);
  assert.deepEqual(ops.at(-1), { op: '(other)', n: 10, in_chars: many.slice(50).reduce((s, x) => s + JSON.stringify(x).length, 0) });
  assert.equal(toolCallRecord({ at: AT, tool: 'apply_operation', args: { steps: [] }, out: {} }).ops, undefined, '빈 목록은 적지 않는다');
});

test('AIC_NO_TOOL_USAGE 는 비지 않았고 0 이 아닐 때 끈다', () => {
  assert.equal(toolUsageForcedOff({}), false);
  assert.equal(toolUsageForcedOff({ AIC_NO_TOOL_USAGE: '' }), false);
  assert.equal(toolUsageForcedOff({ AIC_NO_TOOL_USAGE: '0' }), false);
  assert.equal(toolUsageForcedOff({ AIC_NO_TOOL_USAGE: '1' }), true);
  assert.equal(toolUsageForcedOff({ AIC_NO_TOOL_USAGE: 'yes' }), true);
});

const rec = (i: number, over: Partial<ToolUsageRecord> = {}): ToolUsageRecord => ({ at: AT, tool: `tool_${i}`, error: false, in_chars: i, out_chars: i * 10, ...over });

test('ToolUsageLog: 한 호출이 한 줄이고 뒤에서 차례로 덧붙인다. 읽기는 깨진 줄을 건너뛴다', async () => {
  const data = path.join(tmp(), 'data');
  const log = new ToolUsageLog(data);
  log.record(rec(1));
  log.record(rec(2, { work: 'doc-1', ops: [{ op: 'node.add', n: 2, in_chars: 30 }] }));
  await log.flushed();
  log.record(rec(3, { error: true, out_images: 1, out_image_chars: 99 }));
  await log.flushed();
  assert.equal(fs.readFileSync(toolUsageFile(data), 'utf8').split('\n').filter(Boolean).length, 3);
  fs.appendFileSync(toolUsageFile(data), '{"at":"반쯤 쓴 줄\n[1,2]\n{"at":"2026-12-09T00:00:00Z","tool":"x","in_chars":-1,"out_chars":0}\n');
  assert.deepEqual(readToolUsage(data), [rec(1), rec(2, { work: 'doc-1', ops: [{ op: 'node.add', n: 2, in_chars: 30 }] }), rec(3, { error: true, out_images: 1, out_image_chars: 99 })]);
  assert.deepEqual(readToolUsage(path.join(data, 'none')), [], '파일이 없으면 빈 목록');
});

test('ToolUsageLog: 파일이 한도를 넘으면 새 쪽 절반만 남기고, 남은 파일은 온전한 줄로 시작한다', async () => {
  const data = tmp();
  const limit = 4000;
  const log = new ToolUsageLog(data, limit);
  // 한 번에 쌓인 줄(한 번의 덧붙이기)과 하나씩 쓴 줄 모두
  for (let i = 0; i < 100; i += 1) log.record(rec(i));
  await log.flushed();
  assert.ok(fs.statSync(toolUsageFile(data)).size <= limit / 2, `${fs.statSync(toolUsageFile(data)).size}`);
  for (let i = 100; i < 200; i += 1) {
    log.record(rec(i));
    await log.flushed();
    assert.ok(fs.statSync(toolUsageFile(data)).size <= limit, `${i}: ${fs.statSync(toolUsageFile(data)).size}`);
  }
  const text = fs.readFileSync(toolUsageFile(data), 'utf8');
  const rows = text.split('\n').filter(Boolean);
  for (const row of rows) JSON.parse(row);
  const kept = readToolUsage(data).map((r) => r.tool);
  assert.equal(kept.length, rows.length, '모든 줄이 온전하다');
  assert.equal(kept.at(-1), 'tool_199', '가장 새 줄이 남는다');
  assert.ok(!kept.includes('tool_0') && !kept.includes('tool_100'), '오래된 줄은 버렸다');
  assert.deepEqual(kept, kept.map((_, i) => `tool_${200 - kept.length + i}`), '새 쪽이 빠짐없이 차례대로 남는다');
  assert.deepEqual(fs.readdirSync(data), ['tool-usage.jsonl'], '임시 파일이 남지 않는다');
});

test('ToolUsageLog: 데이터 폴더에 쓰지 못해도 던지지 않는다', async () => {
  const blocked = path.join(tmp(), 'file');
  fs.writeFileSync(blocked, 'a file, not a folder');
  const log = new ToolUsageLog(blocked);
  assert.doesNotThrow(() => log.record(rec(1)));
  await log.flushed();
  log.later(async () => log.writeFixed({ at: AT, instructions_chars: 1, tools_list_chars: 2, tools: [] }));
  log.later(async () => {
    throw new Error('부서짐');
  });
  log.record(rec(2));
  await log.flushed();
  assert.equal(fs.readFileSync(blocked, 'utf8'), 'a file, not a folder');
  // 순환하는 값처럼 JSON 으로 만들 수 없는 기록도 던지지 않는다
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  assert.doesNotThrow(() => new ToolUsageLog(tmp()).record(cyclic as unknown as ToolUsageRecord));
});

test('고정 크기: 메모리 연결로 서버 안내와 tools/list 를 재고, 큰 도구가 앞이다. 파일로 쓰고 다시 읽는다', async () => {
  const server = new McpServer({ name: 't', version: '0' }, { instructions: '안내 글 열두 글자입니다' });
  server.registerTool('small', { description: 'a', inputSchema: {} }, async () => ({ content: [] }));
  server.registerTool('large', { description: 'b'.repeat(300), inputSchema: { x: z.string().describe('y'.repeat(50)) } }, async () => ({ content: [] }));
  const fixed = await measureMcpServer(server, () => Date.parse(AT));
  assert.equal(fixed.at, AT);
  assert.equal(fixed.instructions_chars, '안내 글 열두 글자입니다'.length);
  assert.deepEqual(fixed.tools.map((t) => [t.name, t.description_chars]), [['large', 300], ['small', 1]]);
  assert.ok(fixed.tools[0].chars > 300 + 50 && fixed.tools[1].chars < fixed.tools[0].chars);
  assert.ok(fixed.tools_list_chars >= fixed.tools[0].chars + fixed.tools[1].chars);
  const data = tmp();
  await new ToolUsageLog(data).writeFixed(fixed);
  assert.deepEqual(readToolUsageFixed(data), fixed);
  fs.writeFileSync(toolUsageFixedFile(data), '{ 깨짐');
  assert.equal(readToolUsageFixed(data), null);
});

test('buildMcpServer: toolUsage 를 주면 도구마다 한 줄을 적는다. 작업 id 와 앱 이름이 들고 메모의 글은 없다. 적는 곳이 던져도 도구의 답은 그대로다', async () => {
  const w = await world();
  const links = new Links(w.engine);
  const records: ToolUsageRecord[] = [];
  const connect = async (record: (r: ToolUsageRecord) => void) => {
    const server = buildMcpServer(w.engine, w.reads, new Generations(w.engine, w.reads), new Switches(w.engine), links, w.ai.participant, { toolUsage: { record } });
    const client = new Client({ name: 'Usage Test AI', version: '1' });
    const [c, s] = InMemoryTransport.createLinkedPair();
    await server.connect(s);
    await client.connect(c);
    return { client, close: () => client.close().then(() => server.close()) };
  };
  const text = (r: unknown) => (r as { content: Array<{ text: string }> }).content[0].text;
  const a = await connect((r) => records.push(r));
  try {
    const base = (JSON.parse(text(await a.client.callTool({ name: 'read_concept', arguments: { document: w.documentId, form: 'json' } }))) as { base: string }).base;
    const added = JSON.parse(
      text(
        await a.client.callTool({
          name: 'apply_operation',
          arguments: { document: w.documentId, request_id: 'u1', base_revision: base, steps: [{ op: 'core.memo.add', as: '$m', input: { text: SECRET } }], human_words: SECRET, tip: SECRET },
        }),
      ),
    ) as { ok: boolean; revision: string; ids: Record<string, string> };
    assert.equal(added.ok, true, JSON.stringify(added));
    await a.client.callTool({ name: 'apply_operation', arguments: { document: w.documentId, request_id: 'u2', base_revision: added.revision, steps: [{ op: 'core.memo.update', input: { memo: added.ids.$m, text: `${SECRET} 고침` } }] } });
    const found = text(await a.client.callTool({ name: 'read_memos', arguments: { document: w.documentId, query: 'ZEBRA' } }));
    assert.ok(found.includes(SECRET), '답에는 메모의 글이 있다');
    await a.client.callTool({ name: 'read_concept', arguments: { document: 'doc-none' } });
  } finally {
    await a.close();
  }
  assert.deepEqual(
    records.map((r) => [r.tool, r.work, r.app, r.error, r.ops?.map((o) => `${o.op}x${o.n}`)]),
    [
      ['read_concept', w.documentId, 'usage-test-ai', false, undefined],
      ['apply_operation', w.documentId, 'usage-test-ai', false, ['core.memo.addx1']],
      ['apply_operation', w.documentId, 'usage-test-ai', false, ['core.memo.updatex1']],
      ['read_memos', w.documentId, 'usage-test-ai', false, undefined],
      ['read_concept', 'doc-none', 'usage-test-ai', true, undefined],
    ],
  );
  const read = records[3];
  assert.ok(read.out_chars > SECRET.length && read.in_chars === JSON.stringify({ document: w.documentId, query: 'ZEBRA' }).length);
  assert.ok(!JSON.stringify(records).includes('ZEBRA'), '메모의 글, human_words, tip 은 적지 않는다');
  for (const r of records) assert.match(r.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

  // 적는 곳이 던져도 도구는 그대로 답한다
  const b = await connect(() => {
    throw new Error('적는 곳이 부서짐');
  });
  try {
    const r = (await b.client.callTool({ name: 'list_documents', arguments: {} })) as { isError?: boolean; content: Array<{ text: string }> };
    assert.ok(!r.isError, r.content[0].text);
    assert.equal((JSON.parse(r.content[0].text) as { documents: unknown[] }).documents.length, 1);
  } finally {
    await b.close();
    await links.close();
    await w.storage.close();
  }
});
