// 코어 서버 닫기. 브라우저는 요청을 보내기 전에 소켓을 미리 붙여 둔다. Node 는 닫을 때 이런 소켓을 쉬는 연결로 보지 않아 헤더 시간
// 한도(60초)까지 기다리므로, 서버가 그 소켓을 직접 끊어야 닫기가 바로 끝난다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { Auth } from '../../packages/core/src/index.ts';
import { startCoreServer } from '../../packages/core/src/host/server.ts';
import { story, world } from '../conformance/helpers.ts';

test('코어 닫기: 요청을 보내지 않고 붙어만 있는 소켓이 있어도 바로 끝나고, 요청을 마친 소켓은 그 전까지 답을 받는다', async () => {
  const w = await world();
  const server = await startCoreServer({ engine: w.engine, auth: new Auth(w.storage), plugins: new Map([[story.manifest.id, story]]) });

  // 요청을 하나 마친 연결(keep-alive 로 남는다)
  const done = await fetch(`${server.url}/api/nothing`);
  await done.arrayBuffer();
  assert.ok(done.status >= 400);

  // 붙기만 하고 아무것도 보내지 않는 소켓
  const idle = net.connect(server.port, '127.0.0.1');
  await new Promise<void>((ok, bad) => idle.once('connect', ok).once('error', bad));
  const closed = new Promise<void>((ok) => idle.once('close', () => ok()));
  idle.on('error', () => {});

  const t = Date.now();
  await server.close();
  const took = Date.now() - t;
  await closed;
  assert.ok(took < 5000, `닫기에 ${took}ms 걸렸다`);
});
