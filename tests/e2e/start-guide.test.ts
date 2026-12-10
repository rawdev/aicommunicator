// 호스트 화면의 "AI 에게 처음 할 말"(032 25.1절, rawdev 2026-11-18). 대화창마다의 글, 사람 키로만 읽는 GET /api/start-guide,
// AI 가 MCP 세션을 처음 연 때를 적는 것(사람 키의 세션은 넣지 않는다), 같은 프로세스에서 다시 켜도 그 값이 남는 것을 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage } from '../../packages/core/src/index.ts';
import { startCoreServer } from '../../packages/core/src/host/server.ts';
import { GUIDE_CLIENTS, newAiConnection, START_LINE, startPrompt, type AiConnection } from '../../packages/core/src/host/start-guide.ts';
import { runner, story } from '../conformance/helpers.ts';

const WATCH = '"/usr/bin/node" "/opt/aic/bin/aic.js" "watch" "--port" "4400"';

test('처음 할 말(032 35절): 어느 대화창이든 start_work 를 가리키는 한 줄이다. 대화창마다 다른 것은 start_work 의 응답이 준다(work-start.test.ts)', () => {
  for (const c of GUIDE_CLIENTS) assert.equal(startPrompt({ background: c.background, codexWatch: c.codexWatch, watchCommand: WATCH }), START_LINE);
  assert.doesNotMatch(START_LINE, /watch|백그라운드|[—·]/);
  assert.deepEqual(GUIDE_CLIENTS.filter((c) => c.codexWatch).map((c) => c.id), ['codex']);
  assert.deepEqual(
    GUIDE_CLIENTS.filter((c) => c.background).map((c) => c.id),
    ['claude-code'],
    '백그라운드 명령이 끝나면 AI 를 다시 부르는 것을 확인한 대화창만 watch 를 켠다',
  );
});

async function core(opts: { aiConnection?: AiConnection; watchCommand?: string; setupCommand?: (client: string, port: number) => string } = {}) {
  const storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  const aiKey = await auth.issue(AI_ID);
  const humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([[story.manifest.id, story]]);
  const server = await startCoreServer({ engine: new Engine(storage, runner, plugins), auth, plugins, port: 0, ...opts });
  const get = async (p: string, key = humanKey) => {
    const res = await fetch(`${server.url}${p}`, { headers: { authorization: `Bearer ${key}` } });
    return { status: res.status, text: await res.text() };
  };
  const connect = async (key: string) => {
    const client = new Client({ name: 'guide-test', version: '1.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    return client;
  };
  /** 작업에 매이지 않는 알림 연결을 듣는다. stop 하면 받은 알림의 종류를 돌려준다. */
  const listen = async () => {
    const ctl = new AbortController();
    const res = await fetch(`${server.url}/api/events`, { headers: { authorization: `Bearer ${humanKey}` }, signal: ctl.signal });
    const reader = res.body!.getReader();
    let text = '';
    const reading = (async () => {
      const dec = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (done) return;
        text += dec.decode(value);
      }
    })();
    return async () => {
      await new Promise((r) => setTimeout(r, 200));
      ctl.abort();
      await reading;
      return [...text.matchAll(/^event: (\S+)/gm)].map((m) => m[1]);
    };
  };
  return {
    server,
    aiKey,
    humanKey,
    get,
    connect,
    listen,
    close: async () => {
      await server.close();
      await storage.close();
    },
  };
}

test('GET /api/start-guide: 사람 키로만 읽고 키를 싣지 않는다. 대화창마다 글과 등록 명령이 있고, AI 의 MCP 세션이 열리면 그때를 적는다(사람의 세션은 넣지 않는다)', async () => {
  const setups: Array<[string, number]> = [];
  const c = await core({ watchCommand: WATCH, setupCommand: (client, port) => (setups.push([client, port]), `aic setup ${client} --port ${port}`) });
  try {
    const read = async () => {
      const r = await c.get('/api/start-guide');
      assert.equal(r.status, 200);
      assert.ok(!r.text.includes(c.humanKey) && !r.text.includes(c.aiKey), '키는 어디에도 없다');
      return JSON.parse(r.text);
    };
    const first = await read();
    assert.equal(first.ok, true);
    assert.equal(first.aiConnectedAt, null);
    assert.equal(first.port, c.server.port);
    assert.equal(first.watchCommand, WATCH);
    assert.match(first.since, /^\d{4}-\d\d-\d\dT/);
    assert.deepEqual(first.clients.map((x: { id: string }) => x.id), ['claude-code', 'claude-desktop', 'codex', 'gemini-cli']);
    const code = first.clients[0];
    assert.deepEqual([code.title, code.background, code.setup], ['Claude Code', true, `aic setup claude-code --port ${c.server.port}`]);
    assert.equal(code.prompt, START_LINE, '보낼 글은 한 줄이고 watch 명령은 start_work 의 응답이 준다(032 35절)');
    const desktop = first.clients[1];
    assert.equal(desktop.background, false);
    assert.equal(desktop.prompt, START_LINE);
    assert.deepEqual(setups.at(-1), ['gemini-cli', c.server.port], '등록 명령은 실제로 연 포트로 만든다');
    assert.equal((await c.get('/api/start-guide', c.aiKey)).status, 403, 'AI 키로는 읽지 못한다');

    // 사람 키는 AI 연결로 치지 않는다. 사람 키로는 MCP 세션을 열지 못하고(rawdev 2026-12-09, person-key-mcp.test.ts), 그 시도도 AI 가 연결한
    // 때를 적지 않는다
    const heard = await c.listen();
    await assert.rejects(c.connect(c.humanKey), /This is a person's connection ID/);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal((await read()).aiConnectedAt, null);
    const ai = await c.connect(c.aiKey);
    await ai.listTools();
    // 연결한 때는 참여자를 읽은 뒤 적는다. 곧 적힌다
    let connected = await read();
    for (let i = 0; i < 50 && !connected.aiConnectedAt; i++) {
      await new Promise((r) => setTimeout(r, 20));
      connected = await read();
    }
    assert.match(connected.aiConnectedAt, /^\d{4}-\d\d-\d\dT/);
    assert.deepEqual((await heard()).filter((k) => k === 'ai'), ['ai'], '화면이 듣는 알림 연결에 ai 가 한 번 간다');
    // 두 번째 연결은 처음 연결한 때를 바꾸지 않는다
    const again = await c.connect(c.aiKey);
    await again.listTools();
    assert.equal((await read()).aiConnectedAt, connected.aiConnectedAt);
    await Promise.all([ai.close(), again.close()]);
  } finally {
    await c.close();
  }
});

test('GET /api/start-guide: aic 로 켜지 않은 코어는 watch 명령과 등록 명령이 없고, 같은 프로세스에서 다시 켜면 AI 가 연결한 때가 남는다', async () => {
  const plain = await core();
  try {
    const g = JSON.parse((await plain.get('/api/start-guide')).text);
    assert.equal(g.watchCommand, null);
    assert.deepEqual(g.clients.map((x: { setup: string | null }) => x.setup), [null, null, null, null]);
    assert.doesNotMatch(g.clients[0].prompt, /watch/, 'Claude Code 여도 watch 명령이 없으면 그 줄을 넣지 않는다');
  } finally {
    await plain.close();
  }
  // 플러그인을 설치한 뒤 같은 프로세스에서 다시 켤 때처럼 같은 기록을 넘긴다
  const shared = newAiConnection();
  const before = await core({ aiConnection: shared });
  try {
    const ai = await before.connect(before.aiKey);
    await ai.listTools();
    await ai.close();
  } finally {
    await before.close();
  }
  assert.ok(shared.at);
  const after = await core({ aiConnection: shared });
  try {
    const g = JSON.parse((await after.get('/api/start-guide')).text);
    assert.equal(g.aiConnectedAt, shared.at);
    assert.equal(g.since, shared.since);
  } finally {
    await after.close();
  }
});
