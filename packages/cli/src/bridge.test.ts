// bridge 가 끝날 때 코어의 MCP 세션을 닫는 일(032 33절 12번). 코어는 세션이 닫히면 그 대화가 쥔 커서를 사람에게 돌려준다. 실제 코어와
// bridge 프로세스로 커서가 돌아오는지는 tests/e2e/cursor.test.ts 가 본다. 여기서는 코어가 꺼졌거나 느려도 bridge 가 남지 않는지 본다.
// 대화창의 줄에서 도구 호출의 인자 크기를 재는 WireTap 도 본다. 실제 bridge 프로세스로 기록에 들기까지는 tests/e2e/tool-usage.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { STDIO_DEFAULT_MAX_BUFFER_SIZE } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { readWireMeta, WIRE_META_KEY } from '../../core/src/mcp/tool-usage.ts';
import { bridgeHeaders, END_SESSION_TIMEOUT_MS, endSession, WireTap } from './bridge.ts';

/** terminateSession 이 하는 일을 정하는 가짜 연결. 부른 차례를 적는다. */
function fakeRemote(terminate?: () => Promise<void>) {
  const calls: string[] = [];
  const remote = {
    start: async () => undefined,
    send: async () => undefined,
    close: async () => {
      calls.push('close');
    },
    ...(terminate
      ? {
          terminateSession: async () => {
            calls.push('terminate');
            await terminate();
          },
        }
      : {}),
  } as unknown as Transport;
  return { remote, calls };
}

test('endSession: 세션을 닫은(DELETE) 뒤 연결을 닫는다', async () => {
  const { remote, calls } = fakeRemote(async () => undefined);
  await endSession(remote);
  assert.deepEqual(calls, ['terminate', 'close']);
});

test('endSession: 코어가 꺼졌거나 세션을 모르면(404) 실패를 무시하고 연결을 닫는다', async () => {
  const { remote, calls } = fakeRemote(async () => {
    throw Object.assign(new Error('Failed to terminate session: Not Found'), { code: 404 });
  });
  await endSession(remote);
  assert.deepEqual(calls, ['terminate', 'close']);
});

test('endSession: 코어가 답하지 않으면 정한 시간만 기다리고 연결을 닫는다. 기본은 2초보다 짧다', async () => {
  assert.ok(END_SESSION_TIMEOUT_MS < 2000, `MCP SDK 의 대화창 쪽은 표준 입력을 닫고 2초 뒤에 bridge 를 끈다(${END_SESSION_TIMEOUT_MS})`);
  const { remote, calls } = fakeRemote(() => new Promise<void>(() => undefined));
  const started = Date.now();
  await endSession(remote, 100);
  const took = Date.now() - started;
  assert.ok(took >= 90 && took < 1500, `기다린 시간 ${took}ms`);
  assert.deepEqual(calls, ['terminate', 'close']);
});

test('endSession: 세션 닫기가 없는 연결은 바로 닫는다', async () => {
  const { remote, calls } = fakeRemote();
  await endSession(remote);
  assert.deepEqual(calls, ['close']);
});

test('WireTap: 대화창의 줄에서 tools/call 의 인자 크기와 \\uXXXX 의 수를 재어 그 요청의 _meta 에만 싣는다. 조각이 글자 한가운데서 갈려도 된다', () => {
  const tap = new WireTap();
  const args = '{"query":"\\uba54\\ubaa8 강","tip":"\\ud301"}';
  const line = Buffer.from(
    `{"jsonrpc":"2.0","id":0,"method":"initialize","params":{}}\r\n{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"read_memos","arguments":${args},"_meta":{"progressToken":1}}}\n{"jsonrpc":"2.0","id":"s","method":"tools/call","params":{"name":"x","arguments":{"q":"강"}}}\n`,
    'utf8',
  );
  // 한 바이트씩 넣어도 줄을 다 모은 뒤에 잰다
  for (let i = 0; i < line.length; i += 1) tap.push(line.subarray(i, i + 1));
  const call = { jsonrpc: '2.0' as const, id: 5, method: 'tools/call', params: { name: 'read_memos', arguments: { query: '메모 강', tip: '팁' }, _meta: { progressToken: 1 } as Record<string, unknown> } };
  const marked = tap.mark(call as JSONRPCMessage) as unknown as typeof call;
  const wire = { wire_in_chars: '{"query":"\\uba54\\ubaa8 강"}'.length, escaped_chars: 2 };
  assert.deepEqual(marked.params._meta, { progressToken: 1, [WIRE_META_KEY]: wire }, '대화창의 _meta 는 그대로 두고 더한다');
  assert.deepEqual(marked.params.arguments, call.params.arguments, '인자는 바꾸지 않는다');
  assert.equal(call.params._meta[WIRE_META_KEY], undefined, '받은 메시지는 고치지 않는다');
  assert.deepEqual(readWireMeta(marked.params._meta), wire, '코어가 읽는 모양이다');
  // 한 번 실은 값은 지운다. 같은 id 의 다음 메시지에는 싣지 않는다
  assert.equal(tap.mark(call as JSONRPCMessage), call);
  assert.deepEqual((tap.mark({ jsonrpc: '2.0', id: 's', method: 'tools/call', params: { name: 'x', arguments: { q: '강' } } }) as { params: { _meta: object } }).params._meta, { [WIRE_META_KEY]: { wire_in_chars: '{"q":"강"}'.length, escaped_chars: 0 } });
  // 도구 호출이 아닌 것과 잰 값이 없는 것은 그대로다
  const init = { jsonrpc: '2.0', id: 0, method: 'initialize', params: {} } as JSONRPCMessage;
  assert.equal(tap.mark(init), init);
  const unknown = { jsonrpc: '2.0', id: 99, method: 'tools/call', params: { name: 'x' } } as JSONRPCMessage;
  assert.equal(tap.mark(unknown), unknown);
});

test('WireTap: 끝나지 않은 줄이 표준 입출력의 한도를 넘으면 그 줄은 재지 않고 다음 줄부터 다시 잰다', () => {
  const tap = new WireTap();
  const big = Buffer.alloc(STDIO_DEFAULT_MAX_BUFFER_SIZE + 10, 0x20);
  tap.push(Buffer.from('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"arguments":{"q":"'));
  tap.push(big);
  tap.push(Buffer.from('"}}}\n{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"arguments":{"q":"\\uac00"}}}\n'));
  const one = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { arguments: {} } } as JSONRPCMessage;
  assert.equal(tap.mark(one), one);
  const two = tap.mark({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { arguments: {} } }) as { params: { _meta: Record<string, unknown> } };
  assert.deepEqual(two.params._meta[WIRE_META_KEY], { wire_in_chars: '{"q":"\\uac00"}'.length, escaped_chars: 1 });
});

test('bridgeHeaders: 환경에 Codex 의 대화 번호(CODEX_THREAD_ID)가 있으면 x-aic-codex-thread 머리글로 소문자로 싣는다. 비었거나 대화 번호의 모양이 아니면 싣지 않는다(rawdev 2026-12-11)', () => {
  const thread = '00000000-0000-4000-8000-0000000000AB';
  assert.deepEqual(bridgeHeaders({ CODEX_THREAD_ID: ` ${thread} ` }), { 'x-aic-codex-thread': thread.toLowerCase() });
  assert.deepEqual(bridgeHeaders({}), {});
  assert.deepEqual(bridgeHeaders({ CODEX_THREAD_ID: '  ' }), {});
  assert.deepEqual(bridgeHeaders({ CODEX_THREAD_ID: 'abc' }), {});
  assert.deepEqual(bridgeHeaders({ CODEX_THREAD_ID: `${thread}\r\nx-evil: 1` }), {}, '줄바꿈이 든 값은 싣지 않는다');
});

test('bridgeHeaders: 이 bridge 의 번호는 x-aic-chat 으로 싣고, Codex 의 대화 번호를 알면 싣지 않는다(turn-taking.md 4절)', () => {
  const chat = '00000000-0000-4000-8000-0000000000cd';
  const parent = String(process.ppid);
  assert.deepEqual(bridgeHeaders({}, chat), { 'x-aic-chat': chat, 'x-aic-claude-pid': parent });
  // 이 bridge 를 켠 Claude Code 의 프로세스 번호도 싣는다. 모양이 아니면 부모 프로세스다
  assert.equal(bridgeHeaders({ CLAUDE_PID: '4321' }, chat)['x-aic-claude-pid'], '4321');
  for (const bad of ['0', '-3', '1.5', 'x', '12\r\nx-evil: 1']) assert.equal(bridgeHeaders({ CLAUDE_PID: bad }, chat)['x-aic-claude-pid'], parent, bad);
  assert.deepEqual(bridgeHeaders({ CODEX_THREAD_ID: chat, CLAUDE_PID: '4321' }, '00000000-0000-4000-8000-0000000000ef'), { 'x-aic-codex-thread': chat });
});

test('WireTap: Codex 가 도구 호출의 _meta 에 실은 대화 번호(threadId)와 다른 칸은 그대로 코어로 간다', () => {
  const tap = new WireTap();
  const sent = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'x', arguments: { q: '가' }, _meta: { threadId: 'T', progressToken: 3 } } } as JSONRPCMessage;
  tap.push(Buffer.from(`${JSON.stringify(sent)}\n`));
  const marked = tap.mark(sent) as unknown as { params: { _meta: Record<string, unknown> } };
  assert.equal(marked.params._meta.threadId, 'T');
  assert.equal(marked.params._meta.progressToken, 3);
  assert.ok(marked.params._meta[WIRE_META_KEY], '잰 값도 함께 싣는다');
});
