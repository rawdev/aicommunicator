// 커서의 끝에서 끝까지(032 33절, 47절). 처음은 빈 상태다. AI 는 MCP 도구의 done 으로 빈 상태로 돌려주고, 사람은 호스트 API 의 /cursor 로
// 쥐고([Edit]) 돌려주며([Done]) 요청에 답하고([Allow] [Not now]) AI 에게서 가져온다([Force take back]). 화면은 /instances 의 cursor 칸과
// 종류 cursor 의 알림으로 안다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { startHere } from '../../packages/cli/src/app.ts';
import { layout } from '../../packages/cli/src/paths.ts';
import { runner, story } from '../conformance/helpers.ts';
import { choose } from './start-helper.ts';

let storage: Storage;
let server: CoreServer;
let aiKey: string;
let humanKey: string;

before(async () => {
  storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([[story.manifest.id, story]]);
  const engine = new Engine(storage, runner, plugins);
  engine.cursorOn = true;
  server = await startCoreServer({ engine, auth, plugins, port: 0 });
  // 사람의 커서에 막히는 것을 보는 시험이라, 처음부터 켜져 있는 커서 넘기기를 끈다(cursor.md 6절 8번)
  engine.cursorToAi = () => false;
});

after(async () => {
  await server.close();
  await storage.close();
});

const api = async (p: string, body?: unknown, key = humanKey) =>
  (await fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })).json();

test('AI 의 고침이 빈 커서를 쥐고 done 으로 빈 상태로 돌려준다. 사람이 [Force take back] 으로 가져오면 AI 는 다시 읽고 사람이 수락한 뒤에야 쓴다. 화면에는 cursor 알림이 간다', async () => {
  const ai = new Client({ name: 'cursor-ai', version: '1.0' });
  await ai.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  const call = async (tool: string, args: Record<string, unknown>) => {
    const text = ((await ai.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
    return text.startsWith('{') ? JSON.parse(text) : { text };
  };
  const made = await choose(server.url, humanKey, await call('create_document', { title: '커서' }));
  const doc = made.documentId;
  const path = `/api/documents/${doc}`;
  const events = await fetch(`${server.url}${path}/events`, { headers: { authorization: `Bearer ${humanKey}` } });
  const reader = events.body!.getReader();
  let sse = '';
  void (async () => {
    const dec = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      sse += dec.decode(value);
    }
  })();
  const cursor = async () => (await api(`${path}/instances`)).cursor;
  const node = (name: string) => [{ op: 'node.add', input: { name, kind: '인물' } }];
  const humanOp = async (name: string) => api(`${path}/operations`, { requestId: `h-${name}`, base: (await api(`${path}/instances`)).latest, steps: node(name) });

  // 처음은 빈 상태다(032 47절 2번, rawdev 2026-12-06). 예전에는 사람에게 있었다
  assert.equal((await cursor()).holder, null);
  // AI 가 고치면 커서가 AI 로 간다. 사람의 고침과 옮기기는 거절된다
  let r = await call('apply_operation', { document: doc, request_id: 'a1', base_revision: made.revision, steps: node('철수') });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual({ holder: (await cursor()).holder, participant: (await cursor()).participant }, { holder: 'ai', participant: AI_ID });
  const refused = await humanOp('영희');
  assert.equal(refused.reason, 'cursor_with_ai', JSON.stringify(refused));
  // AIC 는 AI 를 멈추지 못하므로 멈추는 방법을 함께 알린다(rawdev 2026-11-25)
  assert.match(String(refused.message ?? refused.summary), /The AI is working\..*To stop the work, stop the AI in the AI chat/);
  // 사람의 고침은 그 AI 대화에 요청을 접수한다(032 47절 6-1번)
  assert.equal(refused.cursorRequest.participant, HUMAN_ID, JSON.stringify(refused));

  // 거절된 요청의 done 은 돌려주지 않는다
  const bad = await call('apply_operation', { document: doc, request_id: 'a2', base_revision: r.revision, steps: [{ op: 'node.update', input: { node: 'n-없음', name: 'x' } }], done: true });
  assert.equal(bad.ok, false, JSON.stringify(bad));
  assert.equal((await cursor()).holder, 'ai');
  // 사람의 요청은 그 대화의 다음 응답(거절된 응답이어도)에 한 번 실린다. 그 다음 응답에는 다시 싣지 않는다
  assert.equal(bad.cursorRequests?.length, 1, JSON.stringify(bad));
  assert.equal(bad.cursorRequests[0].participant, HUMAN_ID);
  assert.match(bad.cursorRequests[0].text, /asked for the cursor.*Finish what you are doing and call done, or ask your user\./);
  const quiet = await call('read_changes', { document: doc });
  assert.equal(String(quiet.text ?? JSON.stringify(quiet)).includes('asked for the cursor'), false, '같은 요청은 한 번만 싣는다');
  // 마지막 요청에 done 을 적으면 돌아온다
  r = await call('apply_operation', { document: doc, request_id: 'a3', base_revision: r.revision, steps: node('민수'), done: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  // done 은 빈 상태로 돌려준다(032 47절 2번). 기다리던 사람이 고치면 사람이 쥐고, [Done] 으로 돌려준다
  assert.equal((await cursor()).holder, null);
  assert.equal((await humanOp('영희')).ok, true);
  assert.deepEqual({ holder: (await cursor()).holder, participant: (await cursor()).participant }, { holder: 'human', participant: HUMAN_ID });
  const gave = await api(`${path}/cursor`, { action: 'done' });
  assert.deepEqual({ ok: gave.ok, changed: gave.changed, holder: gave.cursor.holder }, { ok: true, changed: true, holder: null });

  // 읽기 도구의 done 으로도 돌려준다
  r = await call('apply_operation', { document: doc, request_id: 'a4', base_revision: (await api(`${path}/instances`)).latest, steps: node('지수') });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((await cursor()).holder, 'ai');
  await call('read_changes', { document: doc, done: true });
  assert.equal((await cursor()).holder, null);

  // 사람이 가져온다([Force take back]). AI 키로는 가져오지 못한다
  r = await call('apply_operation', { document: doc, request_id: 'a5', base_revision: (await api(`${path}/instances`)).latest, steps: node('현수') });
  assert.equal((await cursor()).holder, 'ai');
  assert.equal((await api(`${path}/cursor`, { action: 'take' }, aiKey)).error, 'PERMISSION_DENIED');
  const taken = await api(`${path}/cursor`, { action: 'take' });
  assert.deepEqual({ ok: taken.ok, taken: taken.taken, holder: taken.cursor.holder }, { ok: true, taken: true, holder: 'human' });
  assert.equal((await api(`${path}/cursor`, { action: 'other' })).error, 'INVALID_INPUT');
  // 그 AI 의 이어지는 쓰기는 다시 읽을 때까지 거절된다
  const stopped = await call('apply_operation', { document: doc, request_id: 'a6', base_revision: r.revision, steps: node('잇던 일') });
  assert.equal(stopped.reason, 'cursor_taken', JSON.stringify(stopped));
  // 누가 가져갔는지 AI 의 거절 글에 적는다
  assert.match(stopped.summary, /^The person took the cursor \(.+ pressed Force take back\)\./);
  assert.equal((await cursor()).holder, 'human');
  assert.equal((await humanOp('사람이 고침')).ok, true);
  await call('read_changes', { document: doc });
  // 가져온 사람이 쥐고 있으므로 다시 읽은 AI 의 쓰기도 cursor_with_person 으로 거절되고 요청이 접수된다(032 47절 6번). 예전에는 다시 읽으면 바로 썼다
  const waiting = await call('apply_operation', { document: doc, request_id: 'a7', base_revision: (await api(`${path}/instances`)).latest, steps: node('다시 이음'), done: true });
  assert.equal(waiting.reason, 'cursor_with_person', JSON.stringify(waiting));
  const asked = (await cursor()).requests;
  assert.equal(asked.length, 1, '쥔 사람의 화면에 요청이 보인다');
  const allowed = await api(`${path}/cursor`, { action: 'allow', request: asked[0].id });
  assert.deepEqual({ ok: allowed.ok, holder: allowed.cursor.holder }, { ok: true, holder: 'ai' });
  const resumed = await call('apply_operation', { document: doc, request_id: 'a8', base_revision: (await api(`${path}/instances`)).latest, steps: node('다시 이음'), done: true });
  assert.equal(resumed.ok, true, JSON.stringify(resumed));
  assert.equal((await cursor()).holder, null);

  // 화면에 간 알림: 쥔 쪽이 바뀔 때와 쥔 쪽에게 온 요청이 바뀔 때. id 는 쥔 쪽의 종류이고 빈 상태는 empty 다
  await new Promise((res) => setTimeout(res, 50));
  const kinds = [...sse.matchAll(/event: cursor\ndata: (\S+)/g)].map((m) => m[1]);
  assert.deepEqual(kinds, ['ai', 'ai', 'empty', 'human', 'empty', 'ai', 'empty', 'ai', 'human', 'human', 'ai', 'empty']);
  await reader.cancel();
  await ai.close();
});

test('여러 AI 대화(032 33절 12번): 같은 AI 키의 두 MCP 연결은 커서를 따로 쥔다. 다른 대화의 쓰기는 cursor_with_other_ai 로 거절되고, done 과 연결 닫기로 풀리며, 사람이 가져오면 두 대화 모두 다시 읽어야 하고 사람이 수락해야 쓴다', async () => {
  /** 같은 AI 키로 MCP 연결 하나(대화 하나)를 연다. name 은 initialize 의 clientInfo.name 이다. */
  const connect = async (name: string) => {
    const transport = new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } });
    const client = new Client({ name, version: '1.0' });
    await client.connect(transport);
    const call = async (tool: string, args: Record<string, unknown>) => {
      const text = ((await client.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
      return text.startsWith('{') ? JSON.parse(text) : { text };
    };
    return { client, transport, call };
  };
  const a = await connect('claude-code');
  const b = await connect('codex');
  const made = await choose(server.url, humanKey, await a.call('create_document', { title: '여러 대화' }));
  const doc = made.documentId;
  const path = `/api/documents/${doc}`;
  const events = await fetch(`${server.url}${path}/events`, { headers: { authorization: `Bearer ${humanKey}` } });
  const reader = events.body!.getReader();
  let sse = '';
  void (async () => {
    const dec = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      sse += dec.decode(value);
    }
  })();
  const cursor = async () => (await api(`${path}/instances`)).cursor;
  const latest = async () => (await api(`${path}/instances`)).latest as string;
  const node = (name: string) => [{ op: 'node.add', input: { name, kind: '인물' } }];
  let n = 0;
  const write = async (who: { call: (tool: string, args: Record<string, unknown>) => Promise<any> }, name: string, extra: Record<string, unknown> = {}) =>
    who.call('apply_operation', { document: doc, request_id: `multi-${(n += 1)}`, base_revision: await latest(), steps: node(name), ...extra });

  // A(claude-code)가 고치면 A 가 쥔다. 이름은 앱마다 처음 본 차례이고, 이 컴퓨터의 연결이라 IP 는 싣지 않는다
  let r = await write(a, '철수');
  assert.equal(r.ok, true, JSON.stringify(r));
  const held = await cursor();
  assert.deepEqual(held, { holder: 'ai', participant: AI_ID, since: held.since, app: 'claude-code', label: 'claude-code (conversation 1)' });

  // B(codex)의 고침은 거절되고 아무것도 저장하지 않는다. 메모는 쓴다
  const before = await latest();
  const refused = await write(b, '영희');
  assert.equal(refused.reason, 'cursor_with_other_ai', JSON.stringify(refused));
  assert.equal(refused.error, 'INVALID_STATE');
  assert.match(refused.summary, /^Tell your user now, in the chat, that another AI conversation, claude-code \(conversation 1\), is editing this work and holds the cursor, and that they can press \[Force take back\] on the screen if you should go on now\. This request changed nothing\./);
  // [Take back] 은 [Force take back] 으로 이름이 바뀌었다(032 47절 6-1번)
  assert.match(refused.summary, /Wait until it finishes, or until the person has taken the cursor back, then send again\. Memos can be used even now$/);
  assert.equal(refused.cursor.label, 'claude-code (conversation 1)');
  assert.equal(await latest(), before, '거절된 요청은 아무것도 저장하지 않는다');
  r = await b.call('apply_operation', { document: doc, request_id: 'multi-memo', base_revision: await latest(), steps: [{ op: 'core.memo.add', input: { text: '코덱스의 메모' } }] });
  assert.equal(r.ok, true, JSON.stringify(r));
  // 사람의 거절 글에도 쥔 대화의 이름이 든다
  const human = await api(`${path}/operations`, { requestId: 'multi-h1', base: await latest(), steps: node('사람') });
  assert.equal(human.reason, 'cursor_with_ai', JSON.stringify(human));
  assert.match(human.summary, /^The AI is working\. claude-code \(conversation 1\) is editing\./);

  // 쥐지 않은 B 의 done 은 아무 일도 없고, A 의 done 이 돌려준다
  await b.call('read_changes', { document: doc, done: true });
  assert.equal((await cursor()).label, 'claude-code (conversation 1)');
  await a.call('read_changes', { document: doc, done: true });
  // done 은 빈 상태로 돌려준다(032 47절 2번). 예전에는 사람에게 돌아갔다
  assert.equal((await cursor()).holder, null);
  // 이제 B 가 쥔다
  r = await write(b, '영희');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((await cursor()).label, 'codex (conversation 1)');
  r = await write(a, '클로드의 노드');
  assert.equal(r.reason, 'cursor_with_other_ai', JSON.stringify(r));
  assert.match(r.summary, /codex \(conversation 1\)/);
  await b.call('read_changes', { document: doc, done: true });
  assert.equal((await cursor()).holder, null);

  // A 가 쥔 채로 A 의 연결이 닫히면(DELETE) 빈 상태가 되고, B 가 쓴다
  r = await write(a, '민수');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((await write(b, '막힘')).reason, 'cursor_with_other_ai');
  await a.transport.terminateSession();
  await a.client.close();
  assert.equal((await cursor()).holder, null);
  r = await write(b, '연결이 닫힌 뒤');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((await cursor()).label, 'codex (conversation 1)');

  // 새 claude-code 대화가 이 작업을 읽는다. 사람이 가져오면 두 대화 모두 다시 읽어야 쓴다
  const a2 = await connect('claude-code');
  await a2.call('read_concept', { document: doc });
  const taken = await api(`${path}/cursor`, { action: 'take' });
  assert.deepEqual({ ok: taken.ok, taken: taken.taken, holder: taken.cursor.holder }, { ok: true, taken: true, holder: 'human' });
  const afterTake = await latest();
  assert.equal((await write(b, '잇던 일')).reason, 'cursor_taken');
  assert.equal((await write(a2, '읽기만 한 대화')).reason, 'cursor_taken');
  assert.equal(await latest(), afterTake);
  assert.equal((await cursor()).holder, 'human');
  // 다시 읽은 대화만 풀린다. 가져온 사람이 쥐고 있으므로 다시 읽은 대화의 쓰기는 cursor_with_person 으로 요청이 되고, 사람이 수락하면 그 대화가
  // 쥔다(032 47절 6번). 예전에는 다시 읽으면 바로 썼다
  await a2.call('read_changes', { document: doc });
  r = await write(a2, '다시 읽고 씀');
  assert.equal(r.reason, 'cursor_with_person', JSON.stringify(r));
  const asked = (await cursor()).requests as Array<{ id: string; kind: string; label?: string }>;
  assert.deepEqual(asked.map((q) => [q.kind, q.label]), [['ai', 'claude-code (conversation 2)']]);
  assert.equal((await api(`${path}/cursor`, { action: 'allow', request: asked[0].id })).ok, true);
  r = await write(a2, '다시 읽고 씀');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((await cursor()).label, 'claude-code (conversation 2)', '같은 앱의 둘째 대화다');
  assert.equal((await write(b, '아직 읽지 않음')).reason, 'cursor_taken');
  await b.call('read_changes', { document: doc });
  assert.equal((await write(b, '읽은 뒤')).reason, 'cursor_with_other_ai');
  await a2.call('read_changes', { document: doc, done: true });
  assert.equal((await cursor()).holder, null);

  // 화면에 간 알림: 쥔 쪽이 바뀔 때와 쥔 쪽에게 온 요청이 바뀔 때. id 는 쥔 쪽의 종류이고 빈 상태는 empty 다. 둘째는 사람의 거절된 고침이
  // A 에게 요청을 접수한 것이고, 일곱째는 A 의 연결이 닫혀 빈 상태가 된 것이며, 열째는 a2 의 요청이 접수된 것이다
  await new Promise((res) => setTimeout(res, 50));
  const kinds = [...sse.matchAll(/event: cursor\ndata: (\S+)/g)].map((m) => m[1]);
  assert.deepEqual(kinds, ['ai', 'ai', 'empty', 'ai', 'empty', 'ai', 'empty', 'ai', 'human', 'human', 'ai', 'empty']);
  await reader.cancel();
  await b.client.close();
  await a2.client.close();
});

test('대화창이 bridge 를 닫으면(표준 입력을 닫음) bridge 가 코어의 MCP 세션을 닫아, 그 대화가 쥔 커서가 바로 빈 상태가 된다(032 33절 12번, 47절 2번)', { timeout: 60_000 }, async () => {
  // 대화창이 하듯 bridge 를 띄운다. packages/stdio-bridge 는 aic bridge 와 같은 runBridge 를 쓴다
  const bridge = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('../../packages/stdio-bridge/src/index.ts', import.meta.url))],
    env: { ...process.env, AIC_URL: `${server.url}/mcp`, AIC_KEY: aiKey } as Record<string, string>,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'bridge-test', version: '1.0' });
  await client.connect(bridge);
  const call = async (tool: string, args: Record<string, unknown>) => {
    const text = ((await client.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
    return text.startsWith('{') ? JSON.parse(text) : { text };
  };
  const made = await choose(server.url, humanKey, await call('create_document', { title: 'bridge 닫기' }));
  const docPath = `/api/documents/${made.documentId}`;
  const cursor = async () => (await api(`${docPath}/instances`)).cursor;
  const r = await call('apply_operation', { document: made.documentId, request_id: 'bridge-1', base_revision: made.revision, steps: [{ op: 'node.add', input: { name: '철수', kind: '인물' } }] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((await cursor()).label, 'bridge-test (conversation 1)');

  // MCP SDK 의 대화창 쪽 close 는 표준 입력을 닫고 2초 기다린 뒤 프로세스를 끈다. Windows 에서 그 끄기는 강제라 bridge 가 아무것도 하지
  // 못하므로, 커서가 돌아왔으면 bridge 가 입력이 끝난 것을 보고 스스로 세션을 닫은 것이다
  await client.close();
  const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
  for (let i = 0; i < 50 && (await cursor()).holder === 'ai'; i++) await sleep(20);
  // 예전에는 사람에게 돌아갔다. 지금은 빈 상태다(032 47절 2번)
  assert.deepEqual(await cursor(), { holder: null, participant: null, since: (await cursor()).since });
});

test('코어를 끄고 같은 데이터 폴더로 다시 켜면 커서는 빈 상태로 시작한다(032 33절 1번 rawdev 2026-12-01, 47절 2번 rawdev 2026-12-06)', { timeout: 120_000 }, async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-cursor-restart-'));
  const options = { layout: layout(), port: 0, data, log: () => undefined };
  const call = async (c: Client, tool: string, args: Record<string, unknown>) => {
    const text = ((await c.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
    return text.startsWith('{') ? JSON.parse(text) : { text };
  };
  const read = async (url: string, key: string, p: string) => (await fetch(`${url}${p}`, { headers: { authorization: `Bearer ${key}` } })).json();
  let documentId = '';
  try {
    // 켠 코어(start.ts)는 커서를 쓴다. AI 대화가 고쳐 커서를 쥔 채로 코어를 끈다
    const first = await startHere(options);
    try {
      const ai = new Client({ name: 'restart-test', version: '1.0' });
      await ai.connect(new StreamableHTTPClientTransport(new URL(`${first.core.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${first.core.keys.ai}` } } }));
      const made = await choose(first.core.url, first.core.keys.human, await call(ai, 'create_document', { title: '다시 켜기', plugin: 'aic.story' }));
      documentId = made.documentId;
      const r = await call(ai, 'apply_operation', { document: documentId, request_id: 'restart-1', base_revision: made.revision, steps: [{ op: 'node.add', input: { name: '철수', kind: '인물' } }] });
      assert.equal(r.ok, true, JSON.stringify(r));
      const held = (await read(first.core.url, first.core.keys.human, `/api/documents/${documentId}/instances`)).cursor;
      assert.deepEqual({ holder: held.holder, label: held.label }, { holder: 'ai', label: 'restart-test (conversation 1)' });
      await ai.close();
    } finally {
      await first.stop();
    }

    const second = await startHere(options);
    try {
      const instances = await read(second.core.url, second.core.keys.human, `/api/documents/${documentId}/instances`);
      // 예전에는 사람에게서 시작했다. 지금은 사람이 한 명이어도 빈 상태로 시작한다(032 47절 2번)
      assert.deepEqual(instances.cursor, { holder: null, participant: null, since: null }, '다시 켠 코어는 커서를 빈 상태로 시작한다');
      // 사람은 바로 고친다(빈 커서를 쥔다)
      const human = await fetch(`${second.core.url}/api/documents/${documentId}/operations`, {
        method: 'POST',
        headers: { authorization: `Bearer ${second.core.keys.human}`, 'content-type': 'application/json' },
        body: JSON.stringify({ requestId: 'restart-h1', base: instances.latest, steps: [{ op: 'node.add', input: { name: '영희', kind: '인물' } }] }),
      });
      const body = await human.json();
      assert.equal(body.ok, true, JSON.stringify(body));
    } finally {
      await second.stop();
    }
  } finally {
    try {
      fs.rmSync(data, { recursive: true, force: true });
    } catch {
      // Windows 에서 파일을 아직 놓지 않았으면 임시 폴더는 남는다
    }
  }
});
