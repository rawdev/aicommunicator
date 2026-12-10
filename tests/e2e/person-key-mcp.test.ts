// 사람 키로는 MCP 를 쓰지 못한다(rawdev 2026-12-09). Codex 가 스크립트로 사람 키를 써서 코어의 /mcp 에 붙어 마인드맵을 고치자, 그 변경이 사람의
// 것으로 남고, 커서가 사람에게 갔으며, 보낸 선택을 AI 대화가 맡지 않아 Claude 가 같은 선택을 다시 다뤘다. 코어는 사람 키(이 컴퓨터의 사람과 설정에서
// 더한 원격 사람)의 /mcp 를 세션을 만들기 전에 403 으로 거절하고, 코어의 기록에 한 줄 남긴다. 호스트 API 는 그대로 사람 키로 쓴다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { PERSON_KEY_MCP, startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { runner, story } from '../conformance/helpers.ts';
import { GUIDE } from '../../packages/core/src/mcp/mcp.ts';

let storage: Storage;
let server: CoreServer;
let aiKey: string;
let humanKey: string;
const logged: string[] = [];

before(async () => {
  storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([[story.manifest.id, story]]);
  const engine = new Engine(storage, runner, plugins);
  engine.cursorOn = true;
  server = await startCoreServer({ engine, auth, plugins, port: 0, log: (line) => logged.push(line) });
});

after(async () => {
  await server.close();
  await storage.close();
});

async function api(p: string, body?: unknown, key = humanKey): Promise<{ status: number; body: any }> {
  const res = await fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const instances = async (doc: string) => (await api(`/api/documents/${doc}/instances`)).body as { latest: string; cursor: { holder: string | null; participant?: string } };

/** MCP 요청을 바로 보낸다. SDK 를 거치지 않고 상태와 머리글, 몸을 본다. */
async function rawMcp(key: string, method: 'POST' | 'GET' | 'DELETE', message?: unknown) {
  const res = await fetch(`${server.url}/mcp`, {
    method,
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    ...(message === undefined ? {} : { body: JSON.stringify(message) }),
  });
  const text = await res.text();
  return { status: res.status, session: res.headers.get('mcp-session-id'), text };
}
const initialize = (name: string) => ({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '1.0' } } });

async function connect(key: string, name = 'person-key-test') {
  const client = new Client({ name, version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return client;
}
const call = async (c: Client, tool: string, args: Record<string, unknown>) => {
  const text = ((await c.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
  return text.startsWith('{') ? JSON.parse(text) : { text };
};

test('사람 키의 /mcp 는 initialize 에서 403 과 JSON-RPC 오류로 거절하고, 세션, revision, 커서, 활동에 아무것도 남기지 않는다. 코어의 기록에 키 없이 한 줄 남는다', async () => {
  const made = await api('/api/documents', { title: '사람 키', plugin: story.manifest.id });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const doc = made.body.documentId as string;
  const before = await instances(doc);
  assert.equal(before.cursor.holder, null);
  logged.length = 0;

  // 스크립트가 하듯 바로 붙는다(Codex 가 clientInfo "Codex" 1.0 으로 붙었다)
  const refused = await rawMcp(humanKey, 'POST', initialize('Codex'));
  assert.equal(refused.status, 403);
  assert.equal(refused.session, null, 'MCP 세션 번호를 주지 않는다');
  assert.deepEqual(JSON.parse(refused.text), { jsonrpc: '2.0', error: { code: -32000, message: PERSON_KEY_MCP }, id: null });
  assert.equal(
    PERSON_KEY_MCP,
    "This is a person's connection ID. AIC's MCP server is for AI chat apps, which connect with the AI's connection ID through aic bridge. Register the chat app with aic setup <app> (claude-code, claude-desktop, codex or gemini-cli). Do not use the person's connection ID from keys.json or the screen address.",
  );
  assert.deepEqual(logged, [`MCP: refused a connection with the person's connection ID of ${HUMAN_ID} from app "Codex". AIC's MCP server is for AI chat apps, which use the AI's connection ID`]);
  assert.ok(!logged.join('\n').includes(humanKey) && !logged.join('\n').includes(aiKey), '기록에 키가 없다');

  // initialize 가 아닌 요청과 GET, DELETE 도 같은 글로 거절한다. 세션 번호를 지어 보내면 없는 세션이다
  const write = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'apply_operation', arguments: { document: doc, request_id: 'p-1', base_revision: before.latest, steps: [{ op: 'node.add', input: { name: '사람 키로 더함' } }] } } };
  for (const r of [await rawMcp(humanKey, 'POST', write), await rawMcp(humanKey, 'GET'), await rawMcp(humanKey, 'DELETE')]) {
    assert.equal(r.status, 403, r.text);
    assert.equal(JSON.parse(r.text).error.message, PERSON_KEY_MCP);
  }
  assert.equal(logged.length, 4, '거절할 때마다 한 줄이다');
  assert.ok(logged.slice(1).every((l) => l === `MCP: refused a connection with the person's connection ID of ${HUMAN_ID}. AIC's MCP server is for AI chat apps, which use the AI's connection ID`), logged.join('\n'));

  // MCP SDK 의 연결도 그 글을 보인다
  await assert.rejects(connect(humanKey), (e: Error) => e.message.includes(PERSON_KEY_MCP));

  // 작업은 그대로다. 사람 키로 고친 것이 없고, 커서는 아무도 쥐지 않았으며, 기다림 상자의 활동은 AI 의 것만 있고 비었다
  const after = await instances(doc);
  assert.equal(after.latest, before.latest, 'revision 이 생기지 않았다');
  assert.deepEqual(after.cursor, before.cursor, '커서가 그대로다');
  const activity = (await api(`/api/documents/${doc}/activity`)).body as { ai: Array<{ participant: string; lastCall: unknown }> };
  assert.deepEqual(activity.ai.map((a) => [a.participant, a.lastCall]), [[AI_ID, null]]);
  // 화면이 아는 AI 연결도 없다
  assert.equal((await api('/api/start-guide')).body.aiConnectedAt ?? null, null);
});

test('설정에서 더한 원격 사람의 키도 /mcp 에서 거절하고, 원격 AI 의 키는 받는다', async () => {
  const mina = await api('/api/participants', { kind: 'human', name: 'Mina' });
  assert.equal(mina.status, 200, JSON.stringify(mina.body));
  const helper = await api('/api/participants', { kind: 'ai', name: 'Helper' });
  logged.length = 0;
  const refused = await rawMcp(mina.body.key, 'POST', initialize('script'));
  assert.equal(refused.status, 403);
  assert.equal(JSON.parse(refused.text).error.message, PERSON_KEY_MCP);
  assert.deepEqual(logged, [`MCP: refused a connection with the person's connection ID of ${mina.body.participant.id} from app "script". AIC's MCP server is for AI chat apps, which use the AI's connection ID`]);
  const remoteAi = await connect(helper.body.key, 'remote-app');
  try {
    assert.ok(Array.isArray((await call(remoteAi, 'list_documents', {})).documents), '원격 AI 는 도구를 부른다');
  } finally {
    await remoteAi.close();
  }
  // 원격 사람도 호스트 API 는 그대로 쓴다
  assert.equal((await api('/api/documents', undefined, mina.body.key)).status, 200);
});

test('AI 키는 그대로 MCP 로 고치고 그 revision 은 AI 의 것이다. 사람 키는 호스트 API 로 고친다. 안내문에 사람 키를 쓰지 말라는 줄이 있다', async () => {
  const made = await api('/api/documents', { title: 'AI 키', plugin: story.manifest.id });
  const doc = made.body.documentId as string;
  const ai = await connect(aiKey);
  try {
    const r = await call(ai, 'apply_operation', { document: doc, request_id: 'ai-1', base_revision: (await instances(doc)).latest, steps: [{ op: 'node.add', input: { name: 'AI 가 더함' } }] });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal((await api(`/api/documents/${doc}/history?at=${r.revision}`)).body.who, 'AI');
    assert.deepEqual([(await instances(doc)).cursor.holder, (await instances(doc)).cursor.participant], ['ai', AI_ID], '커서는 AI 대화에 있다');
    await call(ai, 'read_changes', { document: doc, done: true });
    assert.equal((await instances(doc)).cursor.holder, null);
    // 사람은 호스트 API 로 고친다. 그 revision 은 사람의 것이다
    const own = await api(`/api/documents/${doc}/operations`, { requestId: 'h-1', base: (await instances(doc)).latest, steps: [{ op: 'node.add', input: { name: '사람이 더함' } }] });
    assert.equal(own.body.ok, true, JSON.stringify(own.body));
    assert.equal((await api(`/api/documents/${doc}/history?at=${own.body.revision}`)).body.who, 'Person');
    // 안내문을 늘 필요한 것만 남기며 짧게 줄였다(draft_guide_split.md 부록 A)
    assert.ok((ai.getInstructions() ?? '').includes("never use the person's connection ID to call AIC yourself (with a script or any other tool)"));
    // 대화창의 브라우저에 화면을 띄워도 된다(rawdev 2026-12-10 "키가 나가는 문제도 중요하지만, 일을 못해"). 보기만 하라는 제한은 rawdev 가 뺐다.
    assert.ok((ai.getInstructions() ?? '').includes('in your own browser tool, such as the browser pane of your chat app'));
    assert.ok(!(ai.getInstructions() ?? '').includes('never click or type'));
    assert.ok(!(ai.getInstructions() ?? '').includes('Never open the address in your own browser tool'));
    // 화면 주소의 값을 키라고 부르면 AI 가 비밀 자격 증명으로 여겨 화면을 열지 않았다. 이름을 접속 구분자(connection ID)로 바꿨다(rawdev 2026-12-10)
    assert.ok(!/access key|person's key/i.test(GUIDE), '안내문에 access key 나 person\'s key 가 없다');
    assert.ok(GUIDE.includes("The screen's address carries the person's connection ID."));
    // AI 키도 같은 종류의 값이라 AI 의 접속 구분자로 바꿨다(rawdev 2026-12-10). 안내문은 둘을 나눠 적는다
    assert.ok(!/AI key|AI's key/i.test(GUIDE), '안내문에 AI key 가 없다');
    assert.ok(GUIDE.includes("The aic tools use the AI's connection ID, so your changes are recorded as the AI's."));
  } finally {
    await ai.close();
  }
});
