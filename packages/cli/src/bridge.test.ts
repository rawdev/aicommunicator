// bridge 가 끝날 때 코어의 MCP 세션을 닫는 일(032 33절 12번). 코어는 세션이 닫히면 그 대화가 쥔 커서를 사람에게 돌려준다. 실제 코어와
// bridge 프로세스로 커서가 돌아오는지는 tests/e2e/cursor.test.ts 가 본다. 여기서는 코어가 꺼졌거나 느려도 bridge 가 남지 않는지 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { END_SESSION_TIMEOUT_MS, endSession } from './bridge.ts';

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
