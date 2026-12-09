// AI 의 도구 호출마다의 글자 수(rawdev 2026-12-09, packages/core/src/mcp/tool-usage.ts)를 임시 데이터 폴더로 켠 코어로 본다. AI 키로 MCP 에
// 붙어 도구 몇 개와 core.memo 연산을 보낸 apply_operation 을 부르고, 데이터 폴더의 tool-usage.jsonl 과 tool-usage-fixed.json 을 읽어 aic usage 의
// 합계(packages/cli/src/usage.ts)로 견준다. 메모의 글, 키, 경로는 파일에 없다. AIC_NO_TOOL_USAGE 로 켠 코어는 아무것도 적지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { GUIDE, PLUGINS_LINE } from '../../packages/core/src/mcp/mcp.ts';
import { readToolUsage, readToolUsageFixed, toolUsageFile, toolUsageFixedFile } from '../../packages/core/src/mcp/tool-usage.ts';
import { startCore } from '../../packages/core/src/start.ts';
import { toolUsageSummary, usageLines } from '../../packages/cli/src/usage.ts';
import { choose } from './start-helper.ts';

// 이 시험의 코어는 사람의 화면을 브라우저로 열지 않는다
process.env.AIC_NO_BROWSER = '1';

const here = path.dirname(fileURLToPath(import.meta.url));
const packages = path.resolve(here, '../../packages');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aic-tool-usage-e2e-'));
/** 파일에 나오면 안 되는 글. 메모, human_words, tip 에 넣는다. */
const SECRET = 'QUOKKA-5521-메모본문';

type Reply = { isError?: boolean; content: Array<{ type: string; text: string }> };

async function boot(data: string) {
  return startCore({ port: 0, data, language: 'ko', pluginDirs: [packages], log: () => {}, error: () => {} });
}

test('켠 코어는 도구 호출마다 tool-usage.jsonl 에 한 줄을 적고, 켜질 때 고정 크기를 잰다. 내용과 키는 적지 않고 aic usage 의 합계가 맞다', { timeout: 120_000 }, async () => {
  delete process.env.AIC_NO_TOOL_USAGE;
  const data = tmp();
  const core = await boot(data);
  const client = new Client({ name: 'Tool Usage E2E', version: '1' });
  let documentId = '';
  let listedChars = 0;
  let toolNames: string[] = [];
  try {
    assert.ok(core.toolUsage, '데이터 폴더로 켠 코어는 늘 적는다');
    await client.connect(new StreamableHTTPClientTransport(new URL(`${core.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${core.keys.ai}` } } }));
    const listed = await client.listTools();
    listedChars = JSON.stringify(listed).length;
    toolNames = listed.tools.map((t) => t.name);
    const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as Reply;

    assert.ok(!(await call('list_documents', {})).isError);
    const opened = await call('create_document', { title: '글자 수 시험', plugin: 'aic.story' });
    const made = await choose(core.url, core.keys.human, JSON.parse(opened.content[0].text) as Record<string, unknown>);
    assert.equal(made.status, 'created', JSON.stringify(made));
    documentId = made.documentId;
    const added = JSON.parse(
      (
        await call('apply_operation', {
          document: documentId,
          request_id: 'e1',
          base_revision: made.revision,
          steps: [
            { op: 'core.memo.add', as: '$m', input: { text: `${SECRET} 처음` } },
            { op: 'node.add', input: { name: '철수', kind: '인물' } },
          ],
          human_words: SECRET,
          tip: `다음에는 ${SECRET}`,
        })
      ).content[0].text,
    ) as { ok: boolean; revision: string; ids: Record<string, string> };
    assert.equal(added.ok, true, JSON.stringify(added));
    const updated = JSON.parse(
      (await call('apply_operation', { document: documentId, request_id: 'e2', base_revision: added.revision, steps: [{ op: 'core.memo.update', input: { memo: added.ids.$m, text: `${SECRET} 고침` } }] })).content[0].text,
    ) as { ok: boolean };
    assert.equal(updated.ok, true, JSON.stringify(updated));
    const memos = await call('read_memos', { document: documentId, query: 'QUOKKA' });
    assert.ok(memos.content[0].text.includes(`${SECRET} 고침`), '답에는 메모의 글이 있다');
    // 거절된 호출(없는 작업)도 적고 error 로 표시한다
    assert.match((await call('read_concept', { document: 'doc-none' })).content[0].text, /"ok": false/);
  } finally {
    // 끌 때 쓰지 않은 줄과 고정 크기를 마저 쓴다. 파일은 끈 뒤에 읽어, 어긋나도 켠 코어가 시험 프로세스를 붙잡지 않게 한다
    try {
      await client.close();
    } finally {
      await core.close();
    }
  }

  const text = fs.readFileSync(toolUsageFile(data), 'utf8');
  assert.ok(!text.includes('QUOKKA') && !text.includes('메모본문'), '메모의 글, human_words, tip 은 적지 않는다');
  assert.ok(!text.includes(core.keys.ai) && !text.includes(core.keys.human), '키는 적지 않는다');
  assert.ok(!text.includes(data) && !text.includes(JSON.stringify(data).slice(1, -1)), '데이터 폴더의 경로는 적지 않는다');
  assert.ok(!text.includes('철수') && !text.includes('글자 수 시험'), '연산의 input 과 작업 이름은 적지 않는다');
  const records = readToolUsage(data);
  assert.equal(text.split('\n').filter(Boolean).length, records.length, '모든 줄이 읽힌다');
  assert.deepEqual(
    records.map((r) => [r.tool, r.work ?? null, r.app, r.error, r.ops?.map((o) => `${o.op}x${o.n}`) ?? null]),
    [
      ['list_documents', null, 'tool-usage-e2e', false, null],
      ['create_document', null, 'tool-usage-e2e', false, null],
      ['apply_operation', documentId, 'tool-usage-e2e', false, ['core.memo.addx1', 'node.addx1']],
      ['apply_operation', documentId, 'tool-usage-e2e', false, ['core.memo.updatex1']],
      ['read_memos', documentId, 'tool-usage-e2e', false, null],
      ['read_concept', 'doc-none', 'tool-usage-e2e', true, null],
    ],
  );
  for (const r of records) {
    assert.deepEqual(Object.keys(r).filter((k) => !['at', 'tool', 'work', 'app', 'error', 'in_chars', 'out_chars', 'ops'].includes(k)), [], `칸이 늘지 않았다: ${JSON.stringify(r)}`);
    assert.ok(r.in_chars > 0 && r.out_chars > 0, JSON.stringify(r));
    assert.ok(Date.now() - Date.parse(r.at) < 120_000 && r.at.endsWith('Z'));
  }

  // 고정 크기: 이 컴퓨터의 AI 가 받는 서버 안내(이 코어는 watch 명령을 주지 않아 GUIDE 와 플러그인 한 줄)와 tools/list 그대로다
  const fixed = readToolUsageFixed(data);
  assert.ok(fixed, `${toolUsageFixedFile(data)} 가 있다`);
  assert.equal(fixed.instructions_chars, `${GUIDE}\n\n${PLUGINS_LINE}`.length);
  assert.equal(fixed.tools_list_chars, listedChars);
  assert.deepEqual(fixed.tools.map((t) => t.name).sort(), [...toolNames].sort());
  assert.equal(fixed.tools[0].name, 'read_changes', '안내 전체를 설명에 담은 read_changes 가 가장 크다');
  assert.ok(fixed.tools[0].description_chars > GUIDE.length);

  // aic usage 의 합계
  const s = toolUsageSummary(data, { days: 7 });
  assert.equal(s.totals.calls, 6);
  assert.equal(s.totals.errors, 1);
  assert.equal(s.totals.in_chars, records.reduce((n, r) => n + r.in_chars, 0));
  assert.equal(s.tools.find((t) => t.tool === 'apply_operation')?.calls, 2);
  assert.deepEqual(s.ops.map((o) => [o.op, o.calls]).sort(), [['core.memo.add', 1], ['core.memo.update', 1], ['node.add', 1]]);
  assert.deepEqual(s.works.map((w) => [w.work, w.calls]), [[documentId, 3], ['doc-none', 1]], '글자 수가 큰 작업이 앞이다');
  const one = toolUsageSummary(data, { days: 7, work: documentId });
  assert.equal(one.totals.calls, 3);
  assert.deepEqual(one.tools.map((t) => t.tool).sort(), ['apply_operation', 'read_memos']);
  const lines = usageLines(s).join('\n');
  assert.match(lines, /Server instructions: [\d,]+ chars/);
  assert.match(lines, /Tool calls in the last 7 days \(since .*\): 6 calls, [\d,]+ chars in, [\d,]+ chars out, 1 error\(s\)/);
  assert.match(lines, /\n {2}core\.memo\.update +1 +[\d,]+\n/);
  assert.ok(!lines.includes('QUOKKA'));

  // 다시 켜면 같은 파일에 이어서 적는다
  const again = await boot(data);
  try {
    const c2 = new Client({ name: 'Tool Usage E2E', version: '1' });
    await c2.connect(new StreamableHTTPClientTransport(new URL(`${again.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${again.keys.ai}` } } }));
    try {
      await c2.callTool({ name: 'read_concept', arguments: { document: documentId } });
    } finally {
      await c2.close();
    }
  } finally {
    await again.close();
  }
  assert.deepEqual(readToolUsage(data).map((r) => r.tool).slice(-2), ['read_concept', 'read_concept']);
  assert.equal(readToolUsage(data).length, 7);
});

test('AIC_NO_TOOL_USAGE 로 켠 코어는 도구 호출을 적지 않고 고정 크기도 재지 않는다', { timeout: 120_000 }, async () => {
  const data = tmp();
  process.env.AIC_NO_TOOL_USAGE = '1';
  try {
    const core = await boot(data);
    const client = new Client({ name: 'off', version: '1' });
    try {
      assert.equal(core.toolUsage, null);
      await client.connect(new StreamableHTTPClientTransport(new URL(`${core.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${core.keys.ai}` } } }));
      assert.ok(!((await client.callTool({ name: 'list_documents', arguments: {} })) as Reply).isError);
    } finally {
      try {
        await client.close();
      } finally {
        await core.close();
      }
    }
  } finally {
    delete process.env.AIC_NO_TOOL_USAGE;
  }
  assert.equal(fs.existsSync(toolUsageFile(data)), false);
  assert.equal(fs.existsSync(toolUsageFixedFile(data)), false);
});
