// 보낸 선택은 먼저 읽은 대화가 맡는다(rawdev 2026-12-07 "고치는 방법(제안) : 먼저 읽은 대화가 맡습니다."). 같은 AI 키의 두 대화(MCP 세션)가
// 같은 aic watch 알림에 함께 깨어 같은 선택으로 함께 일한 일에서 나왔다. 맡은 것은 메모리에만 둔다. 개념 화면 선택과 결과물의 글 선택을 둘 다 본다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { Activity, CLAIMS_KEPT } from '../../packages/core/src/activity/activity.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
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
  server = await startCoreServer({ engine: new Engine(storage, runner, plugins), auth, plugins, port: 0 });
});

after(async () => {
  await server.close();
  await storage.close();
});

async function connect(name: string) {
  const client = new Client({ name, version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  return client;
}
const callText = async (c: Client, tool: string, args: Record<string, unknown>) => ((await c.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
const call = async (c: Client, tool: string, args: Record<string, unknown>) => JSON.parse(await callText(c, tool, args));
const api = async (p: string, body?: unknown, key = humanKey) =>
  (await fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })).json();
const TAKEN = (id: string) => `Selection ${id} was already taken by another conversation of this AI, which read it first. There is nothing to do for it in this conversation.`;

test('같은 AI 키의 두 대화: 먼저 읽은 대화가 개념 화면 선택을 맡고, 다른 대화는 한 줄만 받는다. 맡은 대화가 닫히면 다음에 읽는 대화가 맡는다', async () => {
  const first = await connect('claim-one');
  const second = await connect('claim-two');
  try {
    const made = await choose(server.url, humanKey, await call(first, 'create_document', { title: '선택 맡기', plugin: 'aic.story' }));
    const doc = made.documentId;
    await call(first, 'list_documents', {});
    const base = (await api(`/api/documents/${doc}/instances`)).latest;
    // 사람이 고르기만 한 것도 둔다. 맡지 못한 대화에는 이것도 붙이지 않는다
    assert.equal((await api(`/api/documents/${doc}/picks`, { pick: { base, payload: { format: 'aic.story/selection-1', rev: base, records: [] }, records: [] } })).ok, true);
    const sent = await api(`/api/documents/${doc}/concept-selections`, { base, role: 'change', said: '여기를 고쳐', payload: { format: 'test/1' }, records: [] });
    assert.equal(sent.ok, true, JSON.stringify(sent));
    const id = sent.selection as string;
    // 아직 아무도 읽지 않아 aic watch 가 깨울 선택이다
    assert.equal((await api(`/api/documents/${doc}/waiting`, undefined, aiKey)).selection?.id, id);

    const one = await callText(first, 'read_selection', { document: doc });
    assert.match(one, new RegExp(`^Selection ${id} \\(current selection\\), `));
    assert.match(one, /여기를 고쳐/);
    // 다른 대화는 선택 id 를 주든 주지 않든 한 줄만 받는다. 고르기만 한 것도 붙지 않는다
    assert.equal(await callText(second, 'read_selection', { document: doc }), TAKEN(id));
    assert.equal(await callText(second, 'read_selection', { document: doc, selection: id }), TAKEN(id));
    // 맡은 대화는 다시 읽어도 그대로 읽는다
    assert.match(await callText(first, 'read_selection', { document: doc, selection: id }), /여기를 고쳐/);
    // 같은 AI 키의 어느 대화든 읽었으므로 aic watch 는 이 선택으로 다시 깨우지 않는다
    assert.equal((await api(`/api/documents/${doc}/waiting`, undefined, aiKey)).selection, null);

    // 맡은 대화의 세션이 코어에서 닫히면(aic bridge 가 끝날 때 보내는 DELETE, cursor.md 12.6절) 다음에 읽는 대화가 맡는다
    await (first.transport as StreamableHTTPClientTransport).terminateSession();
    await first.close();
    await new Promise((r) => setTimeout(r, 100));
    assert.match(await callText(second, 'read_selection', { document: doc, selection: id }), /여기를 고쳐/);
    const third = await connect('claim-three');
    try {
      assert.equal(await callText(third, 'read_selection', { document: doc, selection: id }), TAKEN(id));
    } finally {
      await third.close();
    }
  } finally {
    await first.close().catch(() => undefined);
    await second.close();
  }
});

test('같은 AI 키의 두 대화: 결과물의 글 선택도 먼저 읽은 대화가 맡는다', async () => {
  const first = await connect('claim-text-one');
  const second = await connect('claim-text-two');
  try {
    const made = await choose(server.url, humanKey, await call(first, 'create_document', { title: '글 선택 맡기' }));
    const doc = made.documentId;
    const op = await call(first, 'apply_operation', { document: doc, request_id: 'c1', base_revision: made.revision, steps: [{ op: 'row.add', as: '$장면', input: { list: 'scene', lines: ['영희가 도착한다'] } }] });
    assert.equal(op.ok, true, JSON.stringify(op));
    const begun = await callText(first, 'begin_generation', { document: doc, request_id: 'c2', base_revision: op.revision });
    const head = JSON.parse(begun.slice(0, begun.indexOf('\n\nMaterial text\n')));
    const fin = await call(first, 'finish_generation', { document: doc, generation: head.generation, body: `<<${op.ids.$장면}>>\n영희가 역에 닿았다.`, done: true });
    assert.equal(fin.ok, true, JSON.stringify(fin));
    const art = (await api(`/api/documents/${doc}/artifacts/${fin.artifact}`)) as { text: string };
    const sel = await api(`/api/documents/${doc}/selections`, { artifact: fin.artifact, start: 0, end: 2, text: art.text.slice(0, 2), words: '영희는 늦게 와' });
    assert.equal(sel.ok, true, JSON.stringify(sel));

    assert.equal(await callText(second, 'read_selection', { document: doc }).then((t) => t.includes('영희는 늦게 와')), true, '먼저 읽은 둘째 대화가 맡는다');
    assert.equal(await callText(first, 'read_selection', { document: doc }), TAKEN(sel.selection));
    assert.equal(await callText(first, 'read_selection', { document: doc, selection: sel.selection }), TAKEN(sel.selection));
  } finally {
    await first.close();
    await second.close();
  }
});

test('Activity.claimSelection: 참여자마다 따로 맡고, 닫힌 대화의 것은 다음 대화가 맡으며, 오래된 것부터 버린다', () => {
  const open = new Set(['s1', 's2']);
  const a = new Activity(() => undefined);
  a.connectionOpen = (s) => open.has(s);
  assert.equal(a.claimSelection('d1', 'ai-1', 'sel-1', 's1'), true);
  assert.equal(a.claimSelection('d1', 'ai-1', 'sel-1', 's1'), true, '같은 대화는 다시 맡는다');
  assert.equal(a.claimSelection('d1', 'ai-1', 'sel-1', 's2'), false, '같은 AI 의 다른 대화는 맡지 못한다');
  // 다른 AI 참여자(다른 키)는 지금처럼 따로 읽는다
  assert.equal(a.claimSelection('d1', 'ai-2', 'sel-1', 's9'), true);
  // 다른 작업의 같은 id 는 다른 선택이다
  assert.equal(a.claimSelection('d2', 'ai-1', 'sel-1', 's2'), true);
  // 맡은 대화가 닫히면 다음 대화가 맡는다
  open.delete('s1');
  assert.equal(a.claimSelection('d1', 'ai-1', 'sel-1', 's2'), true);
  assert.equal(a.claimSelection('d1', 'ai-1', 'sel-1', 's1'), false);
  // 세션이 없는 연결이 맡은 것은 닫혔는지 알 수 없어 그대로 둔다
  assert.equal(a.claimSelection('d3', 'ai-1', 'sel-x', null), true);
  assert.equal(a.claimSelection('d3', 'ai-1', 'sel-x', 's2'), false);
  // 기억하는 수를 넘으면 가장 오래된 것을 버린다
  for (let i = 0; i < CLAIMS_KEPT; i++) a.claimSelection('d4', 'ai-1', `n${i}`, 's2');
  assert.equal(a.claimSelection('d4', 'ai-1', 'n0', 's1'), false, '아직 남아 있다');
  a.claimSelection('d4', 'ai-1', 'over', 's2');
  assert.equal(a.claimSelection('d4', 'ai-1', 'n0', 's1'), true, '넘친 만큼 오래된 것부터 버렸다');
});
