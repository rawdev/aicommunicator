// 같은 Codex 대화의 새 MCP 세션과 오래 요청이 없는 AI 대화(rawdev 2026-12-11). Codex 와 일할 때 화면 위쪽 줄의 붙어 있는 참여자 표시에
// "Codex (conversation 1)" 부터 "(conversation 14)" 까지 생겼다. 대화창이 MCP 세션을 닫지(DELETE) 않고 MCP 프로세스를 끝내면 코어는 대화가 끝난
// 것을 모르고, 깨운 Codex 는 새 세션으로 다시 붙는다. 사람이 [Allow] 한 커서는 옛 세션으로 가서, 새 세션의 쓰기가 "다른 AI 대화가 커서를 쥐고
// 있다" 로 거절됐다. 같은 Codex 대화 번호의 새 세션은 옛 세션의 대화 상태를 이어받고, 오래 요청이 없는 대화는 표시에서 빠진다. 클라이언트를
// 닫지 않고 두는 것이 세션을 닫지 않고 끝난 MCP 프로세스의 흉내다(Client.close 는 DELETE 를 보내지 않는다).
import http from 'node:http';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage } from '../../packages/core/src/index.ts';
import { startCoreServer } from '../../packages/core/src/host/server.ts';
import type { CodexWatchStart } from '../../packages/core/src/host/start-guide.ts';
import { runner, story } from '../conformance/helpers.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const T = '00000000-0000-4000-8000-00000000c0d1';
const HEADER = 'x-aic-codex-thread';

type Row = { participant: string; kind: string; label?: string; holding: boolean };

/** 커서를 켠 코어. presenceMs 는 붙어 있는 표시에서 빼는 시간(AIC_PRESENCE_IDLE_MS)이다. 코어의 기록은 logs 에 모은다. */
async function makeCore(o: { presenceMs?: number; codexWatch?: (thread: string, port: number) => CodexWatchStart } = {}) {
  const storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  const ai = await auth.issue(AI_ID);
  const human = await auth.issue(HUMAN_ID);
  const plugins = new Map([[story.manifest.id, story]]);
  // 커서는 엔진을 만들 때 환경 변수를 읽는다
  const saved = process.env.AIC_PRESENCE_IDLE_MS;
  if (o.presenceMs !== undefined) process.env.AIC_PRESENCE_IDLE_MS = String(o.presenceMs);
  let engine: Engine;
  try {
    engine = new Engine(storage, runner, plugins);
  } finally {
    if (saved === undefined) delete process.env.AIC_PRESENCE_IDLE_MS;
    else process.env.AIC_PRESENCE_IDLE_MS = saved;
  }
  engine.cursorOn = true;
  const logs: string[] = [];
  const server = await startCoreServer({ engine, auth, plugins, port: 0, log: (l) => logs.push(l), ...(o.codexWatch ? { session: { codexWatch: o.codexWatch } } : {}) });
  // 사람의 커서에 막히는 것을 보는 시험이라, 처음부터 켜져 있는 커서 넘기기를 끈다(cursor.md 6절 8번)
  engine.cursorToAi = () => false;
  const clients: Client[] = [];
  const api = async (p: string, body?: unknown, key = human) =>
    (await fetch(`${server.url}${p}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })).json();
  /** 같은 AI 키로 MCP 연결(대화창의 MCP 프로세스 하나)을 연다. name 은 initialize 의 clientInfo.name 이다. */
  const connect = async (name: string, headers: Record<string, string> = {}, key = ai) => {
    const client = new Client({ name, version: '1.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}`, ...headers } } });
    await client.connect(transport);
    clients.push(client);
    const call = async (tool: string, args: Record<string, unknown>) => {
      const text = ((await client.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
      return text.startsWith('{') ? JSON.parse(text) : { text };
    };
    return { client, transport, call };
  };
  let n = 0;
  const latest = async (doc: string) => (await api(`/api/documents/${doc}/instances`)).latest as string;
  const write = async (who: { call: (tool: string, args: Record<string, unknown>) => Promise<any> }, doc: string, name: string, extra: Record<string, unknown> = {}) =>
    who.call('apply_operation', { document: doc, request_id: `s-${(n += 1)}`, base_revision: await latest(doc), steps: [{ op: 'node.add', input: { name, kind: '인물' } }], ...extra });
  const cursor = async (doc: string) => (await api(`/api/documents/${doc}/instances`)).cursor;
  /** 붙어 있는 참여자 표시의 AI 줄. */
  const aiRows = async (doc: string) => ((await api(`/api/documents/${doc}/instances`)).presence as Row[]).filter((r) => r.kind === 'ai').map((r) => ({ label: r.label, holding: r.holding }));
  const newWork = async (title: string) => (await api('/api/documents', { title, plugin: story.manifest.id })).documentId as string;
  const close = async () => {
    for (const c of clients) await c.close().catch(() => undefined);
    await server.close();
    await storage.close();
  };
  return { server, engine, ai, human, logs, api, connect, write, cursor, aiRows, newWork, close };
}

test('같은 Codex 대화(start_work 의 codex_thread)가 새 MCP 세션으로 다시 붙으면 옛 세션의 대화 상태를 이어받는다. 사람이 [Allow] 로 옛 세션에 넘긴 커서를 새 세션이 쓰고, 붙어 있는 표시는 하나다', async () => {
  const c = await makeCore();
  try {
    const doc = await c.newWork('깨운 Codex');
    const old = await c.connect('codex-mcp-client');
    await old.call('start_work', { client: 'codex', codex_thread: T });
    // 사람이 고치는 중이라 Codex 의 쓰기는 요청이 되고, Codex 는 차례를 끝낸다
    assert.equal((await c.api(`/api/documents/${doc}/cursor`, { action: 'edit' })).ok, true);
    const waiting = await c.write(old, doc, '철수');
    assert.equal(waiting.reason, 'cursor_with_person', JSON.stringify(waiting));
    const asked = (await c.cursor(doc)).requests as Array<{ id: string }>;
    assert.equal(asked.length, 1);
    // Codex 가 MCP 프로세스를 끝냈지만 세션을 닫지(DELETE) 않았다. 사람이 [Allow] 하면 커서는 옛 세션으로 간다
    const allowed = await c.api(`/api/documents/${doc}/cursor`, { action: 'allow', request: asked[0].id });
    assert.deepEqual([allowed.ok, allowed.cursor.holder, allowed.cursor.label], [true, 'ai', 'codex-mcp-client (conversation 1)']);
    // 깨운 Codex 가 새 MCP 세션으로 다시 붙어 같은 대화 번호로 start_work 를 부른다. 예전에는 다른 AI 대화로 보여 cursor_with_other_ai 로 거절됐다
    const fresh = await c.connect('codex-mcp-client');
    await fresh.call('start_work', { client: 'codex', codex_thread: T });
    const r = await c.write(fresh, doc, '철수');
    assert.equal(r.ok, true, JSON.stringify(r));
    // 같은 대화라 이름도 그대로이고 붙어 있는 표시는 하나다
    assert.deepEqual(await c.aiRows(doc), [{ label: 'codex-mcp-client (conversation 1)', holding: true }]);
    assert.equal((await c.cursor(doc)).label, 'codex-mcp-client (conversation 1)');
    // 새 세션의 done 이 돌려준다
    assert.equal((await c.write(fresh, doc, '영희', { done: true })).ok, true);
    assert.equal((await c.cursor(doc)).holder, null);
    // 코어의 기록: 옛 세션이 처음 알린 줄 하나와, 새 세션이 그 대화를 이었다는 줄 하나다
    const lines = c.logs.filter((l) => l.includes(`Codex conversation ${T}`) && l.includes('start_work'));
    assert.equal(lines.length, 2, JSON.stringify(c.logs));
    assert.ok(!lines[0].includes('continues'), JSON.stringify(c.logs));
    assert.ok(lines[1].includes('continues') && lines[1].includes('codex-mcp-client (conversation 1)'), JSON.stringify(c.logs));
  } finally {
    await c.close();
  }
});

test('aic bridge 가 알린 Codex 대화 번호(x-aic-codex-thread)로 같은 대화의 세션을 하나로 묶는다. 옛 세션의 요청도 같은 대화이고, 새 세션이 닫히면 옛 세션은 따로다. 다른 컴퓨터의 연결은 그 머리글을 믿지 않는다', async () => {
  const c = await makeCore();
  try {
    const doc = await c.newWork('머리글');
    // 대문자로 와도 같은 번호다
    const first = await c.connect('codex-mcp-client', { [HEADER]: T.toUpperCase() });
    let r = await c.write(first, doc, '철수');
    assert.equal(r.ok, true, JSON.stringify(r));
    const second = await c.connect('codex-mcp-client', { [HEADER]: T });
    // 새 세션이 같은 대화의 커서를 이어받아 쓴다. 예전에는 cursor_with_other_ai 였다
    r = await c.write(second, doc, '영희');
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(await c.aiRows(doc), [{ label: 'codex-mcp-client (conversation 1)', holding: true }]);
    // 옛 세션으로 다시 요청이 와도 같은 대화다
    r = await c.write(first, doc, '민수');
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(await c.aiRows(doc), [{ label: 'codex-mcp-client (conversation 1)', holding: true }]);
    // 코어의 기록에 앱 이름, 대화 번호, 어디서 알았는지, 이어받은 대화가 한 줄씩 남는다. 연결 ID 와 세션 번호는 남기지 않는다
    assert.ok(c.logs.some((l) => l.includes(`Codex conversation ${T}`) && l.includes('from the bridge') && !l.includes('continues')), JSON.stringify(c.logs));
    assert.ok(c.logs.some((l) => l.includes(`Codex conversation ${T}`) && l.includes('from the bridge') && l.includes('codex-mcp-client (conversation 1)')), JSON.stringify(c.logs));
    assert.ok(!c.logs.some((l) => l.includes(c.ai) || l.includes(c.human)), '키는 남기지 않는다');
    for (const t of [first.transport, second.transport]) assert.ok(!c.logs.some((l) => l.includes(t.sessionId!)), '세션 번호는 남기지 않는다');

    // 새 세션이 닫히면(DELETE) 그 대화가 쥔 커서가 풀리고, 옛 세션은 따로인 대화가 된다
    await second.transport.terminateSession();
    assert.equal((await c.cursor(doc)).holder, null);
    r = await c.write(first, doc, '다시');
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal((await c.cursor(doc)).label, 'codex-mcp-client (conversation 2)');

    // 다른 컴퓨터의 연결(원격 참여자)이 보낸 머리글은 믿지 않는다. 같은 번호를 보내도 세션마다 따로인 대화다
    const helper = await c.api('/api/participants', { kind: 'ai', name: 'Helper' });
    assert.ok(helper.key, JSON.stringify(helper));
    // 원격 참여자는 작업마다 켠 뒤에 들어온다(cursor.md 13절 10번)
    assert.equal((await c.api(`/api/documents/${doc}/participants`, { participant: helper.participant.id, allowed: true })).ok, true);
    const ra = await c.connect('codex-mcp-client', { [HEADER]: T }, helper.key);
    const rb = await c.connect('codex-mcp-client', { [HEADER]: T }, helper.key);
    await ra.call('read_concept', { document: doc });
    await rb.call('read_concept', { document: doc });
    const remote = ((await c.api(`/api/documents/${doc}/instances`)).presence as Row[]).filter((x) => x.participant === helper.participant.id);
    assert.equal(remote.length, 2, JSON.stringify(remote));
  } finally {
    await c.close();
  }
});

test('같은 Codex 대화의 새 세션은 옛 세션이 맡은 선택을 이어서 읽는다. 다른 대화는 그대로 맡지 못한다', async () => {
  const c = await makeCore();
  try {
    const doc = await c.newWork('선택');
    const old = await c.connect('codex-mcp-client', { [HEADER]: T });
    const other = await c.connect('claude-code');
    const base = (await c.api(`/api/documents/${doc}/instances`)).latest;
    const sent = await c.api(`/api/documents/${doc}/concept-selections`, { base, role: 'change', said: '여기를 고쳐', payload: { format: 'test/1' }, records: [] });
    assert.equal(sent.ok, true, JSON.stringify(sent));
    const id = sent.selection as string;
    assert.match((await old.call('read_selection', { document: doc, selection: id })).text, /여기를 고쳐/);
    // 옛 세션의 연결은 열린 채다. 예전에는 새 세션이 다른 대화로 보여 이미 맡은 선택이라고 한 줄만 받았다
    const fresh = await c.connect('codex-mcp-client', { [HEADER]: T });
    assert.match((await fresh.call('read_selection', { document: doc, selection: id })).text, /여기를 고쳐/);
    assert.match((await other.call('read_selection', { document: doc, selection: id })).text, new RegExp(`^Selection ${id} was already taken by another conversation of this AI`));
  } finally {
    await c.close();
  }
});

test('실제 aic bridge 프로세스: 환경 변수 CODEX_THREAD_ID 가 있으면 코어에 대화 번호를 알려, 같은 Codex 대화의 옛 세션이 쥔 커서를 이어받는다', { timeout: 60_000 }, async () => {
  const c = await makeCore();
  try {
    const doc = await c.newWork('bridge 의 대화 번호');
    const old = await c.connect('codex-mcp-client');
    await old.call('start_work', { client: 'codex', codex_thread: T });
    assert.equal((await c.write(old, doc, '철수')).ok, true);
    const bridge = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('../../packages/stdio-bridge/src/index.ts', import.meta.url))],
      env: { ...process.env, AIC_URL: `${c.server.url}/mcp`, AIC_KEY: c.ai, CODEX_THREAD_ID: T } as Record<string, string>,
      stderr: 'pipe',
    });
    const client = new Client({ name: 'codex-mcp-client', version: '1.0' });
    await client.connect(bridge);
    try {
      const text = ((await client.callTool({ name: 'apply_operation', arguments: { document: doc, request_id: 'bridge-t1', base_revision: (await c.api(`/api/documents/${doc}/instances`)).latest, steps: [{ op: 'node.add', input: { name: '영희', kind: '인물' } }] } })) as { content: Array<{ text: string }> }).content[0].text;
      assert.equal(JSON.parse(text).ok, true, text);
      assert.deepEqual(await c.aiRows(doc), [{ label: 'codex-mcp-client (conversation 1)', holding: true }]);
      assert.ok(c.logs.some((l) => l.includes(`Codex conversation ${T}`) && l.includes('from the bridge')), JSON.stringify(c.logs));
    } finally {
      await client.close();
    }
  } finally {
    await c.close();
  }
});

test('오래 요청이 없는 AI 대화는 붙어 있는 표시에서 빠지고 presence 알림이 간다. 다시 요청하면 다시 나온다. 커서를 쥔 대화와 사람에게 보낸 요청이 기다리는 대화는 빠지지 않는다', { timeout: 60_000 }, async () => {
  const IDLE = 1000;
  const c = await makeCore({ presenceMs: IDLE });
  const events = new AbortController();
  try {
    const doc = await c.newWork('오래 쉼');
    const res = await fetch(`${c.server.url}/api/documents/${doc}/events`, { headers: { authorization: `Bearer ${c.human}` }, signal: events.signal });
    const reader = res.body!.getReader();
    let sse = '';
    void (async () => {
      const dec = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        sse += dec.decode(value);
      }
    })().catch(() => undefined);
    const presenceEvents = () => [...sse.matchAll(/event: presence\n/g)].length;
    const until = async (fn: () => Promise<boolean>, what: string) => {
      for (let i = 0; i < 200 && !(await fn()); i++) await sleep(50);
      assert.ok(await fn(), what);
    };

    const a = await c.connect('claude-code');
    const b = await c.connect('codex-mcp-client');
    await a.call('read_concept', { document: doc });
    assert.equal((await c.write(b, doc, '철수')).ok, true);
    assert.deepEqual(await c.aiRows(doc), [
      { label: 'claude-code (conversation 1)', holding: false },
      { label: 'codex-mcp-client (conversation 1)', holding: true },
    ]);
    const before = presenceEvents();
    // a 는 연결이 열린 채 요청이 없다. 정한 시간이 지나면 빠지고 화면에 알린다. 커서를 쥔 b 는 남는다
    await until(async () => (await c.aiRows(doc)).length === 1, 'a 가 빠진다');
    assert.deepEqual(await c.aiRows(doc), [{ label: 'codex-mcp-client (conversation 1)', holding: true }]);
    await until(async () => presenceEvents() > before, '빠질 때 presence 알림이 간다');
    // 다시 요청하면 다시 나온다. 처음 본 차례다
    const back = presenceEvents();
    await a.call('read_concept', { document: doc });
    assert.deepEqual((await c.aiRows(doc)).map((r) => r.label), ['claude-code (conversation 1)', 'codex-mcp-client (conversation 1)']);
    await until(async () => presenceEvents() > back, '다시 나올 때 presence 알림이 간다');

    // b 가 돌려주고 사람이 쥔다. a 의 쓰기는 사람에게 요청이 되고, 그 요청이 기다리는 동안 a 는 빠지지 않는다. 요청이 없는 b 는 빠진다
    assert.equal((await c.write(b, doc, '영희', { done: true })).ok, true);
    assert.equal((await c.api(`/api/documents/${doc}/cursor`, { action: 'edit' })).ok, true);
    assert.equal((await c.write(a, doc, '민수')).reason, 'cursor_with_person');
    await until(async () => (await c.aiRows(doc)).length === 1, 'b 가 빠진다');
    assert.deepEqual(await c.aiRows(doc), [{ label: 'claude-code (conversation 1)', holding: false }]);
    await sleep(IDLE + 200);
    assert.deepEqual(await c.aiRows(doc), [{ label: 'claude-code (conversation 1)', holding: false }], '요청이 기다리는 대화는 남는다');
    await reader.cancel().catch(() => undefined);
  } finally {
    events.abort();
    await c.close();
  }
});

test('POST /api/codex-watch: 대화 번호를 모르는 Codex 연결 가운데 오래 요청이 없는 것은 짐작의 후보에서 빼서, 낡은 연결 때문에 several 이 되지 않는다', { timeout: 60_000 }, async () => {
  const IDLE = 1000;
  const c = await makeCore({ presenceMs: IDLE, codexWatch: () => ({ started: true, ready: true }) });
  try {
    const ask = async () => (await (await fetch(`${c.server.url}/api/codex-watch`, { method: 'POST', headers: { authorization: `Bearer ${c.ai}`, 'content-type': 'application/json' }, body: JSON.stringify({ thread: T }) })).json()) as { link?: string };
    const stale = await c.connect('codex-mcp-client');
    await stale.call('list_documents', {});
    await sleep(IDLE + 300);
    const live = await c.connect('codex-mcp-client');
    await live.call('list_documents', {});
    // 예전에는 두 연결이 모두 후보라 several 이었다
    assert.equal((await ask()).link, 'linked');
    // 이은 것은 요청이 이어지는 연결이다. 그 연결의 start_work 는 codex_thread 가 없어도 그 대화 번호로 깨운다
    const woke = await live.call('start_work', { client: 'codex' });
    assert.deepEqual([woke.wake.how, woke.wake.ready], ['codex_watch', true], JSON.stringify(woke.wake));
    const other = await stale.call('start_work', { client: 'codex' });
    assert.equal(other.wake.ready, false, JSON.stringify(other.wake));
    assert.ok(c.logs.some((l) => l.includes(`Codex conversation ${T}`) && l.includes('aic watch')), JSON.stringify(c.logs));
  } finally {
    await c.close();
  }
});

// A plain HTTP client without the SDK's automatic GET stream. It may exit without DELETE.
async function plainMcp(c: Awaited<ReturnType<typeof makeCore>>, extra: Record<string, string> = {}) {
  const url = c.server.url + '/mcp';
  const headers: Record<string, string> = {
    ...extra, Authorization: 'Bearer ' + c.ai, 'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  let id = 0;
  const post = (method: string, params: unknown = {}) => fetch(url, {
    method: 'POST', headers,
    body: JSON.stringify({ jsonrpc: '2.0', ...(method.startsWith('notifications/') ? {} : { id: ++id }), method, params }),
  });
  const init = await post('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'plain', version: '1' } });
  assert.equal(init.status, 200);
  await init.text();
  const session = init.headers.get('mcp-session-id');
  assert.ok(session);
  headers['Mcp-Session-Id'] = session;
  const ready = await post('notifications/initialized');
  assert.equal(ready.status, 202);
  await ready.text();
  return {
    url, headers,
    async ping() {
      const r = await post('ping');
      await r.text();
      return r.status;
    },
    async call(name: string, args: Record<string, unknown>) {
      const response = await post('tools/call', { name, arguments: args });
      assert.equal(response.status, 200);
      const text = (await response.json()).result.content[0].text;
      return text.startsWith('{') ? JSON.parse(text) : { text };
    },
  };
}

async function idleCore(ms: number) {
  const saved = process.env.AIC_MCP_SESSION_IDLE_MS;
  process.env.AIC_MCP_SESSION_IDLE_MS = String(ms);
  try {
    return await makeCore();
  } finally {
    if (saved === undefined) delete process.env.AIC_MCP_SESSION_IDLE_MS;
    else process.env.AIC_MCP_SESSION_IDLE_MS = saved;
  }
}

test('MCP 유휴 만료는 방치된 연결만 닫고, 열린 GET과 주기적인 POST, 진행 중인 본문을 보호한다', async () => {
  const ms = 500;
  const c = await idleCore(ms);
  const abort = new AbortController();
  try {
    const doc = await c.newWork('MCP idle test');
    const lost = await plainMcp(c);
    await lost.call('read_concept', { document: doc });
    const stream = await plainMcp(c);
    const events = await fetch(stream.url, { headers: { ...stream.headers, Accept: 'text/event-stream' }, signal: abort.signal });
    assert.equal(events.status, 200);
    const live = await plainMcp(c);
    const slow = await plainMcp(c);
    // POST의 본문을 정리 주기보다 오래 열어 둔다.
    const request = http.request(slow.url, { method: 'POST', headers: slow.headers });
    const response = new Promise<number | undefined>((resolve, reject) => {
      request.on('error', reject);
      request.on('response', (r) => { r.resume(); resolve(r.statusCode); });
    });
    request.write('{"jsonrpc":"2.0",');
    try {
      for (let i = 0; i < 8; i++) {
        await sleep(150);
        assert.equal(await live.ping(), 200);
      }
      assert.equal(await lost.ping(), 404);
      assert.equal((await c.aiRows(doc)).length, 0);
      assert.equal(await stream.ping(), 200);
      request.end('"method":"ping","id":2}');
      assert.equal(await response, 200);
      assert.equal(await slow.ping(), 200);
    } finally {
      request.destroy();
    }
    abort.abort();
    await sleep(ms * 2 + 150);
    assert.equal(await stream.ping(), 404);
    const fresh = await plainMcp(c);
    assert.equal(await fresh.ping(), 200);
    const closed = await fetch(fresh.url, { method: 'DELETE', headers: fresh.headers });
    assert.equal(closed.status, 200);
    await closed.text();
    assert.equal(await fresh.ping(), 404);
  } finally {
    abort.abort();
    await c.close();
  }
});

test('MCP 유휴 정리는 다른 작업에 커서 요청이 있거나 커서를 쥔 세션도 남긴다', async () => {
  const ms = 500;
  const c = await idleCore(ms);
  try {
    const doc = await c.newWork('커서 대기');
    const other = await c.newWork('마지막으로 읽은 작업');
    const client = await plainMcp(c);
    assert.equal((await c.api(`/api/documents/${doc}/cursor`, { action: 'edit' })).ok, true);
    assert.equal((await c.write(client, doc, '민수')).reason, 'cursor_with_person');
    const [request] = (await c.cursor(doc)).requests;
    await client.call('read_concept', { document: other });
    await sleep(ms * 2 + 150);
    assert.equal(await client.ping(), 200);
    const allowed = await c.api(`/api/documents/${doc}/cursor`, { action: 'allow', request: request.id });
    assert.equal(allowed.cursor.holder, 'ai');
    await sleep(ms * 2 + 150);
    assert.equal((await c.write(client, doc, '민수', { done: true })).ok, true);
    await sleep(ms * 2 + 150);
    assert.equal(await client.ping(), 404);
  } finally {
    await c.close();
  }
});

test('다른 작업에서 지켜보는 Codex 대화는 유지하고 이어받기 전의 낡은 연결만 정리한다', async () => {
  const ms = 600;
  const c = await idleCore(ms);
  const abort = new AbortController();
  try {
    const doc = await c.newWork('알림을 연 작업');
    const other = await c.newWork('마지막으로 읽은 작업');
    const old = await plainMcp(c, { [HEADER]: T });
    const current = await plainMcp(c, { [HEADER]: T });
    const events = await fetch(c.server.url + '/api/documents/' + doc + '/events?watch=codex&thread=' + T, {
      headers: { Authorization: 'Bearer ' + c.ai }, signal: abort.signal,
    });
    assert.equal(events.status, 200);
    await current.call('read_concept', { document: other });
    await sleep(ms * 2 + 200);
    assert.equal(await old.ping(), 404);
    assert.equal(await current.ping(), 200);
    abort.abort();
    await sleep(ms * 2 + 200);
    assert.equal(await current.ping(), 404);
  } finally {
    abort.abort();
    await c.close();
  }
});

test('MCP 유휴 정리를 0으로 끄면 POST 전용 연결도 유지한다', async () => {
  const c = await idleCore(0);
  try {
    const client = await plainMcp(c);
    await sleep(1100);
    assert.equal(await client.ping(), 200);
  } finally {
    await c.close();
  }
});
