// 옮기기의 끝에서 끝까지(032 9절, 10.3절). AI 는 MCP 도구로, 사람은 호스트 API 로 같은 편집 인스턴스를 본다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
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

async function connect() {
  const client = new Client({ name: 'switch-ai', version: '1.0' });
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

test('AI 가 인스턴스를 더하고, 사람이 화면에서 바로 옮긴 뒤, AI 의 제안에 AI 가 답하고 사람이 동의해 다시 돌아온다. 화면 API 와 AI 읽기가 같은 편집 인스턴스를 보이고 화면에는 switch 알림이 간다', async () => {
  const ai = await connect();
  const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '두 이야기' }));
  const doc = made.documentId;
  const events = await fetch(`${server.url}/api/documents/${doc}/events`, { headers: { authorization: `Bearer ${humanKey}` } });
  const reader = events.body!.getReader();
  let sse = '';
  const pump = (async () => {
    const dec = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      sse += dec.decode(value);
    }
  })();

  const first = await call(ai, 'apply_operation', { document: doc, request_id: 'e1', base_revision: made.revision, steps: [{ op: 'node.add', input: { name: '철수' } }] });
  assert.deepEqual(first.editing, { id: 'p1', title: 'Story List', kind: 'concept' });
  const added = await call(ai, 'add_instance', { document: doc, request_id: 'e2', base_revision: first.revision, package: 'aic.story', title: '둘째 이야기' });
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(added.instance, 'p2');
  assert.equal(added.editing.id, 'p1');
  // 이 코어에는 연결 정의가 없다. 없는 연결 이름은 TARGET_NOT_FOUND 다(032 3.2절).
  const link = await call(ai, 'add_instance', { document: doc, request_id: 'e3', base_revision: added.revision, connection: 'md-folder' });
  assert.equal(link.error, 'TARGET_NOT_FOUND');
  const described = await call(ai, 'describe_document', { document: doc });
  // 지금 편집 줄(editingText)은 editing 과 같아 AI 에게는 싣지 않는다(2026-12-10)
  assert.deepEqual(described.editing, { id: 'p1', title: 'Story List', kind: 'concept' });
  assert.equal('editingText' in described, false);
  assert.deepEqual(described.instances.map((i: { id: string; title: string }) => `${i.id} ${i.title}`), ['p1 Story List', 'p2 둘째 이야기']);

  // 사람이 화면에서 목적지를 고르면 AI 의 확인을 기다리지 않고 그 요청에서 옮긴다
  let inst = await api(`/api/documents/${doc}/instances`);
  assert.equal(inst.editing.id, 'p1');
  assert.equal(inst.proposal, null);
  const moved = await api(`/api/documents/${doc}/switch`, { to: 'p2', base: inst.latest, requestId: 'h-1' });
  assert.equal(moved.ok, true, JSON.stringify(moved));
  assert.equal(moved.switched, true);
  assert.equal(moved.proposal.status, 'committed');
  assert.equal(moved.switch.mode, 'direct');

  inst = await api(`/api/documents/${doc}/instances`);
  assert.equal(inst.editing.id, 'p2');
  assert.equal(inst.proposal, null);
  assert.equal(inst.lastSwitch.mode, 'direct');
  const screen = await api(`/api/documents/${doc}/screen`);
  assert.equal(screen.instance, 'p2');
  assert.equal(screen.ui, '/plugin/aic.story/ui/index.html');
  const concept = await api(`/api/documents/${doc}/concept`);
  assert.equal(concept.instance, 'p2');
  assert.equal(concept.editing.id, 'p2');
  assert.match(await callText(ai, 'read_concept', { document: doc }), /^Editing now: p2 둘째 이야기\n/);
  assert.match(await callText(ai, 'read_changes', { document: doc, since: added.revision }), new RegExp(`Switch: from p1 to p2 \\(switched by the person, ${moved.revision}\\)`));
  assert.match((await api(`/api/documents/${doc}/concept?instance=p1`)).text, /철수/);

  // 옮긴 뒤 도착한 AI 의 옛 기준 요청. AI 는 이 거절과 응답의 editing 으로 옮김을 안다
  const late = await call(ai, 'apply_operation', { document: doc, request_id: 'e7', base_revision: added.revision, steps: [{ op: 'node.add', input: { name: '늦음' } }] });
  assert.equal(late.reason, 'switched_since_base');
  assert.equal(late.editing.id, 'p2');
  // 편집 인스턴스가 아닌 p1 도 instance 로 옮기지 않고 고친다(rawdev 2026-12-11). 응답이 고친 화면을 적고, 화면의 인스턴스 읽기가 그 화면에
  // AI 가 고친 revision 을 준다
  const other = await call(ai, 'apply_operation', { document: doc, request_id: 'e8', base_revision: moved.revision, instance: 'p1', steps: [{ op: 'node.add', input: { name: '다른 화면의 인물' } }] });
  assert.equal(other.ok, true, JSON.stringify(other));
  assert.equal(other.editing.id, 'p2');
  assert.deepEqual(other.edited, [{ id: 'p1', title: 'Story List', package: 'aic.story' }]);
  assert.match(other.editedNote, /show_on_screen/);
  const marked = await api(`/api/documents/${doc}/instances`);
  assert.equal(marked.editing.id, 'p2');
  assert.deepEqual(marked.aiEdited, { p1: other.revision });
  // 그 화면의 조작은 describe_document 에 operations 와 instance 를 주어 읽는다
  const forms = await call(ai, 'describe_document', { document: doc, operations: ['node.add'], instance: 'p1' });
  assert.deepEqual(forms.operations.map((o: { op: string }) => o.op), ['node.add'], JSON.stringify(forms));

  // AI 가 돌아가자고 제안했다가 하던 일이 남아 반대한다. 반대한 제안은 사람이 동의해도 AI 의 답을 기다린다
  const back = await call(ai, 'propose_switch', { document: doc, request_id: 'e9', base_revision: other.revision, to: 'p1', reason: '첫 이야기로' });
  assert.equal(back.proposal.status, 'waiting_human');
  const declined = await call(ai, 'answer_switch', { document: doc, request_id: 'e10', base_revision: back.revision, proposal: back.proposal.id, accept: false, reason: '영희를 마저 쓴다' });
  assert.equal(declined.proposal.status, 'waiting_ai', JSON.stringify(declined));
  const waiting = await api(`/api/documents/${doc}/switch`, { proposal: back.proposal.id, action: 'agree', base: (await api(`/api/documents/${doc}/instances`)).latest, requestId: 'h-2' });
  assert.equal(waiting.switched, false, JSON.stringify(waiting));
  assert.equal(waiting.proposal.status, 'waiting_ai');
  // AI 의 다음 응답에 제안이 붙는다
  const work = await call(ai, 'apply_operation', { document: doc, request_id: 'e11', base_revision: waiting.revision, steps: [{ op: 'node.add', input: { name: '영희' } }] });
  assert.equal(work.switch_proposal.id, back.proposal.id);
  // AI 의 변경은 사람이 아직 보지 못했다. AI 의 동의만으로는 옮기지 않고 사람의 확인을 다시 기다린다
  const seen = waiting.revision;
  const answered = await call(ai, 'answer_switch', { document: doc, request_id: 'e12', base_revision: work.revision, proposal: back.proposal.id, accept: true });
  assert.equal(answered.switched, false, JSON.stringify(answered));
  assert.equal(answered.proposal.status, 'waiting_human');
  // 화면이 아직 받지 못한 AI 변경이 있으면 stale_view 다
  const stale = await api(`/api/documents/${doc}/switch`, { proposal: back.proposal.id, action: 'agree', base: seen });
  assert.equal(stale.reason, 'stale_view');
  // AI 의 키로는 화면의 답을 보낼 수 없다
  const byAi = await api(`/api/documents/${doc}/switch`, { proposal: back.proposal.id, action: 'agree', base: (await api(`/api/documents/${doc}/instances`)).latest }, aiKey);
  assert.equal(byAi.error, 'PERMISSION_DENIED');
  // 사람이 메모를 쓰고 다시 읽어 [옮기기] 를 누른다. AI 의 답 뒤에 쓴 메모가 있어도 기다리지 않고 옮기며, 그 메모는 사람의 몫으로 남는다
  const memo = await api(`/api/documents/${doc}/operations`, { requestId: 'h-memo', base: (await api(`/api/documents/${doc}/instances`)).latest, steps: [{ op: 'core.memo.add', input: { text: '사람의 메모' } }] });
  assert.equal(memo.ok, true, JSON.stringify(memo));
  const again = await api(`/api/documents/${doc}/switch`, { proposal: back.proposal.id, action: 'agree', base: (await api(`/api/documents/${doc}/instances`)).latest });
  assert.equal(again.switched, true, JSON.stringify(again));
  assert.equal(again.switch.mode, 'agreed');
  assert.deepEqual(again.switch.pendingHuman, [memo.revision]);
  inst = await api(`/api/documents/${doc}/instances`);
  assert.equal(inst.editing.id, 'p1');
  assert.equal(inst.lastSwitch.mode, 'agreed');
  assert.match(
    await callText(ai, 'read_changes', { document: doc, since: work.revision }),
    new RegExp(`Switch: from p2 to p1 \\(agreed by the person, ${again.revision}\\)\\. Changes by the person the AI has not seen yet: ${memo.revision}`),
  );
  await ai.close();

  await new Promise((r) => setTimeout(r, 50));
  assert.ok(sse.includes(`event: switch\ndata: ${moved.proposal.id}`), sse);
  assert.ok(sse.includes(`event: switch\ndata: ${back.proposal.id}`), sse);
  assert.ok(sse.includes(`data: ${moved.revision}`), 'switch revision 도 revision 알림으로 간다');
  await reader.cancel();
  await pump.catch(() => {});
});
