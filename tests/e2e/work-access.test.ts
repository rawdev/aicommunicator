// 작업마다 들어올 수 있는 원격 참여자의 끝에서 끝까지(cursor.md 13절 8번과 10번, 032 47.2절, rawdev 2026-12-17). 원격 참여자(remote-<n>)는 이 컴퓨터의
// 사람이 작업마다 켠 작업에만 들어오고, 기본 참여자(human-1, ai-1)는 늘 모든 작업에 들어온다. 코어는 갈래가 아니라 작업의 목록(work_access)을
// 보므로 끈 뒤에는 갈래가 있어도 거절하고, 그 작업에 연 알림 연결과 MCP 대화를 곧바로 닫는다. 작업 목록(/api/home, /api/documents, 저장소의 작업,
// list_documents)에는 들어올 수 있는 작업만 나온다. 원격 참여자가 만든 작업에는 그 참여자가 들어가고, 보관 작업은 원래 작업의 목록을 따른다.
// 목록을 읽고 바꾸는 것은 이 컴퓨터의 human-1 만 한다(GET, POST /api/documents/<id>/participants).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { NOT_ON_WORK_LIST } from '../../packages/core/src/auth/work-access.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { runner, story } from '../conformance/helpers.ts';

let storage: Storage;
let server: CoreServer;
let engine: Engine;
let humanKey: string;
let aiKey: string;
/** 원격 사람(Pia)과 원격 AI(Helper). */
let pia: { id: string; key: string };
let helper: { id: string; key: string };

before(async () => {
  storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  humanKey = await auth.issue(HUMAN_ID);
  aiKey = await auth.issue(AI_ID);
  const plugins = new Map([[story.manifest.id, story]]);
  engine = new Engine(storage, runner, plugins);
  server = await startCoreServer({ engine, auth, plugins, port: 0 });
  const p = await api('/api/participants', { kind: 'human', name: 'Pia' });
  pia = { id: p.body.participant.id, key: p.body.key };
  const h = await api('/api/participants', { kind: 'ai', name: 'Helper' });
  helper = { id: h.body.participant.id, key: h.body.key };
});

after(async () => {
  await server.close();
  await storage.close();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function api(p: string, body?: unknown, key = humanKey): Promise<{ status: number; body: any }> {
  const res = await fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

/** Host 나 Origin 머리를 직접 정해 보낸다. fetch 는 Host 를 바꾸지 못한다. */
function raw(method: string, p: string, headers: Record<string, string>, body?: unknown): Promise<number> {
  const u = new URL(server.url);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: u.hostname, port: u.port, path: p, method, headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

/** 작업의 알림(SSE)을 연다. 서버가 연결을 끊으면 ended 가 참이 된다. 거절이면 JSON 한 번으로 끝난다. */
async function listen(doc: string, key: string) {
  const res = await fetch(`${server.url}/api/documents/${doc}/events`, { headers: { authorization: `Bearer ${key}` } });
  const reader = res.body!.getReader();
  const state = { text: '', ended: false };
  void (async () => {
    const dec = new TextDecoder();
    for (;;) {
      const r = await reader.read().catch(() => ({ done: true, value: undefined }));
      if (r.done) {
        state.ended = true;
        return;
      }
      state.text += dec.decode(r.value);
    }
  })();
  return { state, type: res.headers.get('content-type') ?? '', close: () => reader.cancel().catch(() => undefined) };
}

async function until(check: () => boolean | Promise<boolean>, what: string, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(10);
  }
  assert.fail(`기다렸지만 오지 않았다: ${what}`);
}

async function connect(key: string): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
  const client = new Client({ name: 'work-access', version: '1.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } });
  await client.connect(transport);
  return { client, transport };
}

/** MCP 도구를 부르고 첫 글을 JSON 으로 읽는다. JSON 이 아니면 { text } 다. */
async function call(c: Client, tool: string, args: Record<string, unknown>): Promise<Record<string, any>> {
  const r = (await c.callTool({ name: tool, arguments: args })) as { content: Array<{ type: string; text?: string }> };
  const first = r.content.find((x) => x.type === 'text')?.text ?? '';
  try {
    return JSON.parse(first) as Record<string, unknown>;
  } catch {
    return { text: first };
  }
}

async function newWork(title: string, key = humanKey): Promise<string> {
  const made = await api('/api/documents', { title, plugin: story.manifest.id }, key);
  assert.ok(made.body?.documentId, JSON.stringify(made.body));
  return made.body.documentId as string;
}

let rid = 0;
const latestOf = async (doc: string, key = humanKey) => (await api(`/api/documents/${doc}/waiting`, undefined, key)).body.latest as string;
const write = async (doc: string, key: string, name: string) =>
  (await api(`/api/documents/${doc}/operations`, { requestId: `wa-${(rid += 1)}`, base: await latestOf(doc, key), steps: [{ op: 'node.add', input: { name } }] }, key)).body;
const setAccess = (doc: string, participant: string, allowed: boolean, key = humanKey) => api(`/api/documents/${doc}/participants`, { participant, allowed }, key);
const listOf = async (doc: string) => {
  const r = await api(`/api/documents/${doc}/participants`);
  assert.equal(r.body.ok, true, JSON.stringify(r.body));
  return r.body as { owner: string; participants: Array<{ id: string; kind: string; name: string; allowed: boolean }> };
};
const allowedIds = async (doc: string) => (await listOf(doc)).participants.filter((p) => p.allowed).map((p) => p.id);
const branchOf = (doc: string, participant: string) => storage.transaction(doc, (tx) => tx.branch(participant), { readOnly: true });
const refusedHttp = (r: { body: any }) => r.body?.ok === false && r.body.error === 'PERMISSION_DENIED' && r.body.reason === NOT_ON_WORK_LIST;
const refusedMcp = (r: Record<string, any>) => r.ok === false && r.error === 'PERMISSION_DENIED' && r.reason === NOT_ON_WORK_LIST;
const homeIds = async (key: string) => ((await api('/api/home', undefined, key)).body.documents as Array<{ id: string }>).map((d) => d.id);
const docIds = async (key: string) => ((await api('/api/documents', undefined, key)).body as Array<{ id: string }>).map((d) => d.id);
const storageDocIds = async (key: string) => {
  const name = (await api('/api/storages')).body.storages[0].name as string;
  const r = await api(`/api/storages/${encodeURIComponent(name)}/documents`, undefined, key);
  assert.equal(r.body.ok, true, JSON.stringify(r.body));
  return (r.body.documents as Array<{ id: string }>).map((d) => d.id);
};
const listedIds = async (c: Client) => ((await call(c, 'list_documents', {})).documents as Array<{ id: string }>).map((d) => d.id);

test('새로 더한 원격 참여자는 어느 작업에도 들어오지 못한다. 거절은 PERMISSION_DENIED 의 not_on_work_list 이고, 작업을 만들 때 받은 갈래가 있어도 그렇다. 작업 목록에도 나오지 않는다', async () => {
  const doc = await newWork('켜지 않은 작업');
  // 작업을 만들 때 그때의 참여자 모두에게 갈래가 생긴다. 코어는 갈래가 아니라 목록을 본다
  assert.ok(await branchOf(doc, pia.id), '작업을 만들 때 원격 사람의 갈래가 생긴다');
  assert.ok(await branchOf(doc, helper.id), '작업을 만들 때 원격 AI 의 갈래가 생긴다');
  // 원격 사람: 읽기, 쓰기, 알림 모두 거절된다
  for (const p of [`/api/documents/${doc}/concept`, `/api/documents/${doc}/memos`, `/api/documents/${doc}/instances`]) {
    const r = await api(p, undefined, pia.key);
    assert.ok(refusedHttp(r), `${p}: ${JSON.stringify(r.body)}`);
  }
  const op = await api(`/api/documents/${doc}/operations`, { requestId: `wa-${(rid += 1)}`, base: await latestOf(doc), steps: [{ op: 'node.add', input: { name: '안 들어감' } }] }, pia.key);
  assert.ok(refusedHttp(op), JSON.stringify(op.body));
  const events = await listen(doc, pia.key);
  await until(() => events.state.ended, '거절한 알림 연결이 끝난다');
  assert.ok(!events.type.includes('text/event-stream'), events.type);
  assert.equal(JSON.parse(events.state.text).reason, NOT_ON_WORK_LIST);
  // 화면이 거절의 글을 고르도록 summary 에 무엇을 하면 되는지 적는다
  assert.match((await api(`/api/documents/${doc}/concept`, undefined, pia.key)).body.summary, /\[Participants\]/);
  // 원격 AI: 작업을 주는 도구는 모두 거절된다
  const ai = await connect(helper.key);
  try {
    for (const [tool, args] of [
      ['read_concept', { document: doc }],
      ['read_changes', { document: doc }],
      ['describe_document', { document: doc }],
    ] as const) {
      const out = await call(ai.client, tool, args);
      assert.ok(refusedMcp(out), `${tool}: ${JSON.stringify(out)}`);
    }
    assert.ok(!(await listedIds(ai.client)).includes(doc), 'list_documents 에 나오지 않는다');
  } finally {
    await ai.client.close();
  }
  // 작업을 만든 뒤에 더한 원격 참여자는 갈래가 없다. 거절은 갈래를 만들지 않는다
  const late = await api('/api/participants', { kind: 'ai', name: 'Late' });
  const lateAi = await connect(late.body.key);
  try {
    assert.ok(refusedMcp(await call(lateAi.client, 'read_concept', { document: doc })), '늦게 더한 AI 의 read_concept 거절');
    assert.ok(refusedMcp(await call(lateAi.client, 'apply_operation', { document: doc, request_id: 'late-1', base_revision: await latestOf(doc), steps: [{ op: 'node.add', input: { name: '안 들어감' } }] })), '늦게 더한 AI 의 apply_operation 거절');
  } finally {
    await lateAi.client.close();
  }
  assert.equal(await branchOf(doc, late.body.participant.id), null);
  assert.equal((await api(`/api/participants/${late.body.participant.id}/remove`, {})).body.ok, true);
  // 작업 목록: 처음 화면, /api/documents, 저장소의 작업, 저장소의 작업 수
  assert.ok(!(await homeIds(pia.key)).includes(doc), '원격 사람의 처음 화면에 나오지 않는다');
  assert.ok(!(await docIds(pia.key)).includes(doc), '원격 사람의 /api/documents 에 나오지 않는다');
  assert.ok(!(await storageDocIds(pia.key)).includes(doc), '원격 사람의 저장소 작업에 나오지 않는다');
  const counts = async (key: string) => (await api('/api/storages', undefined, key)).body.storages[0].documents as number;
  assert.ok((await counts(pia.key)) < (await counts(humanKey)), '원격 참여자의 저장소 작업 수는 들어올 수 있는 작업만이다');
  // 기본 참여자는 그대로다
  assert.ok((await homeIds(humanKey)).includes(doc), 'human-1 의 처음 화면에 나온다');
  assert.ok((await docIds(humanKey)).includes(doc), 'human-1 의 /api/documents 에 나온다');
  assert.equal((await api(`/api/documents/${doc}/concept`)).body.ok, true);
  const local = await connect(aiKey);
  try {
    assert.ok((await listedIds(local.client)).includes(doc), 'ai-1 의 list_documents 에 나온다');
    assert.notEqual((await call(local.client, 'read_concept', { document: doc })).ok, false);
  } finally {
    await local.client.close();
  }
  assert.equal(await engine.mayEnter(doc, HUMAN_ID), true);
  assert.equal(await engine.mayEnter(doc, AI_ID), true);
  assert.equal(await engine.mayEnter(doc, pia.id), false);
  // 목록에는 원격 참여자만 나오고 아무도 켜지 않았다
  const list = await listOf(doc);
  assert.deepEqual(list.participants.map((p) => [p.id, p.kind, p.name, p.allowed]), [[pia.id, 'human', 'Pia', false], [helper.id, 'ai', 'Helper', false]]);
  assert.equal(list.owner, doc);
});

test('켜면 들어오고 처음 요청에 갈래가 생긴다. 끄면 갈래가 있어도 다시 거절되고, 그 작업에 연 알림 연결과 MCP 대화가 곧바로 닫힌다. 다른 작업의 연결은 그대로다', async () => {
  const doc = await newWork('켰다 끄는 작업');
  const other = await newWork('그대로 두는 작업');
  for (const d of [doc, other]) for (const id of [pia.id, helper.id]) {
    const on = await setAccess(d, id, true);
    assert.deepEqual([on.body.ok, on.body.changed, on.body.owner, on.body.participant.allowed], [true, true, d, true], JSON.stringify(on.body));
  }
  // 두 번 켜도 바뀐 것이 없다
  assert.equal((await setAccess(doc, pia.id, true)).body.changed, false);
  assert.deepEqual(await allowedIds(doc), [pia.id, helper.id]);
  // 원격 사람이 읽고 쓴다. 갈래가 생긴다
  assert.equal((await api(`/api/documents/${doc}/concept`, undefined, pia.key)).body.ok, true);
  assert.equal((await write(doc, pia.key, '피아가 씀')).ok, true);
  assert.ok(await branchOf(doc, pia.id), '원격 사람의 갈래');
  assert.ok((await homeIds(pia.key)).includes(doc), '켠 작업은 원격 사람의 처음 화면에 나온다');
  assert.ok((await docIds(pia.key)).includes(doc), '켠 작업은 원격 사람의 /api/documents 에 나온다');
  assert.ok((await storageDocIds(pia.key)).includes(doc), '켠 작업은 원격 사람의 저장소 작업에 나온다');
  // 원격 AI 가 두 작업에 요청한다
  const ai = await connect(helper.key);
  const spare = await connect(helper.key);
  const onDoc = await listen(doc, pia.key);
  const onOther = await listen(other, pia.key);
  try {
    assert.notEqual((await call(ai.client, 'read_concept', { document: doc })).ok, false);
    assert.notEqual((await call(spare.client, 'read_concept', { document: other })).ok, false);
    assert.ok((await listedIds(ai.client)).includes(doc), '켠 작업은 원격 AI 의 list_documents 에 나온다');
    assert.ok(await branchOf(doc, helper.id), '원격 AI 의 갈래');
    await until(() => onDoc.state.text.includes(': connected') && onOther.state.text.includes(': connected'), '두 알림 연결이 열린다');
    assert.ok(onDoc.type.includes('text/event-stream'), '켠 작업의 알림 연결은 SSE 다');
    const session = ai.transport.sessionId!;
    const spareSession = spare.transport.sessionId!;
    assert.ok(session && spareSession, '두 MCP 대화의 id');

    // 원격 사람을 끄면 그 작업의 알림 연결만 닫힌다
    const off = await setAccess(doc, pia.id, false);
    assert.deepEqual([off.body.ok, off.body.changed, off.body.participant.allowed], [true, true, false], JSON.stringify(off.body));
    await until(() => onDoc.state.ended, '끈 작업의 알림 연결이 닫힌다');
    await sleep(50);
    assert.equal(onOther.state.ended, false, '다른 작업의 알림 연결은 그대로다');
    // 갈래는 남지만 거절된다. 기록도 남는다
    assert.ok(await branchOf(doc, pia.id), '끈 뒤에도 갈래는 남는다');
    assert.ok(refusedHttp(await api(`/api/documents/${doc}/concept`, undefined, pia.key)), '끈 뒤의 읽기 거절');
    assert.ok(refusedHttp({ body: await write(doc, pia.key, '안 들어감') }), '끈 뒤의 쓰기 거절');
    assert.ok(!(await homeIds(pia.key)).includes(doc), '끈 작업은 처음 화면에서 빠진다');
    assert.ok((await homeIds(pia.key)).includes(other), '다른 작업은 처음 화면에 남는다');
    assert.equal((await api(`/api/documents/${other}/concept`, undefined, pia.key)).body.ok, true);

    // 원격 AI 를 끄면 그 작업에 요청한 MCP 대화가 닫힌다. 다른 작업에만 요청한 대화는 그대로다
    assert.equal((await setAccess(doc, helper.id, false)).body.ok, true);
    const init = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${helper.key}` };
    const list = JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list', params: {} });
    const closed = await fetch(`${server.url}/mcp`, { method: 'POST', headers: { ...init, 'mcp-session-id': session }, body: list });
    assert.equal(closed.status, 404, '끈 작업에 요청한 대화는 닫혔다');
    await closed.body?.cancel();
    assert.ok(refusedMcp(await call(spare.client, 'read_concept', { document: doc })), '남은 대화도 그 작업에는 들어오지 못한다');
    assert.notEqual((await call(spare.client, 'read_concept', { document: other })).ok, false);
    assert.ok(!(await listedIds(spare.client)).includes(doc), '끈 작업은 list_documents 에서 빠진다');
    assert.ok(await branchOf(doc, helper.id), '갈래는 남는다');

    // 다시 켜면 들어온다
    assert.equal((await setAccess(doc, pia.id, true)).body.changed, true);
    assert.equal((await api(`/api/documents/${doc}/concept`, undefined, pia.key)).body.ok, true);
  } finally {
    await onDoc.close();
    await onOther.close();
    await ai.client.close().catch(() => undefined);
    await spare.client.close();
  }
});

test('원격 참여자가 만든 작업에는 그 참여자가 들어간다. 다른 원격 참여자는 들어오지 못한다. 원격 AI 가 연 시작으로 만든 작업도 같다', async () => {
  // 원격 사람이 호스트 API 로 만든다
  const doc = await newWork('피아가 만든 작업', pia.key);
  assert.deepEqual(await allowedIds(doc), [pia.id]);
  assert.equal((await api(`/api/documents/${doc}/concept`, undefined, pia.key)).body.ok, true);
  assert.ok((await homeIds(pia.key)).includes(doc), '만든 작업은 만든 원격 사람의 처음 화면에 나온다');
  const ai = await connect(helper.key);
  try {
    assert.ok(refusedMcp(await call(ai.client, 'read_concept', { document: doc })), '다른 원격 참여자는 들어오지 못한다');
    // 원격 AI 가 시작을 열고 이 컴퓨터의 사람이 골라 만든다
    const opened = await call(ai.client, 'create_document', { title: '헬퍼가 연 작업', plugin: story.manifest.id });
    assert.equal(opened.ok, true, JSON.stringify(opened));
    const chosen = await api(`/api/starts/${opened.start}/choose`, { plugin: story.manifest.id, title: '헬퍼가 연 작업' });
    assert.equal(chosen.body.ok, true, JSON.stringify(chosen.body));
    const made = chosen.body.start.document as string;
    assert.deepEqual(await allowedIds(made), [helper.id]);
    assert.notEqual((await call(ai.client, 'read_concept', { document: made })).ok, false);
    assert.ok((await listedIds(ai.client)).includes(made), '만든 작업은 연 원격 AI 의 list_documents 에 나온다');
    assert.ok(refusedHttp(await api(`/api/documents/${made}/concept`, undefined, pia.key)), '다른 원격 참여자는 들어오지 못한다');
  } finally {
    await ai.client.close();
  }
  // 이 컴퓨터의 사람과 AI 가 만든 작업에는 아무도 들어가지 않는다
  assert.deepEqual(await allowedIds(await newWork('사람이 만든 작업')), []);
});

test('보관 작업은 원래 작업의 목록을 따른다. 보관 작업에서 켜고 끄면 원래 작업의 목록이 바뀐다', async () => {
  const doc = await newWork('보관할 작업');
  const added = (await engine.addInstance({ documentId: doc, participant: AI_ID, tool: { name: 'test' } }, { requestId: `wa-${(rid += 1)}`, base: await latestOf(doc), package: story.manifest.id, title: '1화' })) as unknown as { ok: boolean; instance: string };
  assert.equal(added.ok, true, JSON.stringify(added));
  const moved = await api(`/api/documents/${doc}/archive`, { requestId: `wa-${(rid += 1)}`, base: await latestOf(doc), instances: [added.instance], moveId: 'wa-move' });
  assert.equal(moved.body.ok, true, JSON.stringify(moved.body));
  const archive = moved.body.archive.document as string;
  assert.notEqual(archive, doc);
  // 원격 참여자는 두 작업 모두 들어오지 못한다
  assert.ok(refusedHttp(await api(`/api/documents/${archive}/concept`, undefined, pia.key)), '보관 작업의 읽기 거절');
  assert.ok(!(await homeIds(pia.key)).includes(archive), '보관 작업은 처음 화면에 나오지 않는다');
  assert.equal((await listOf(archive)).owner, doc, '보관 작업의 목록은 원래 작업의 것이다');
  // 원래 작업에서 켜면 보관 작업에도 들어온다
  assert.equal((await setAccess(doc, pia.id, true)).body.ok, true);
  assert.equal((await api(`/api/documents/${archive}/concept`, undefined, pia.key)).body.ok, true);
  assert.ok((await homeIds(pia.key)).includes(archive), '원래 작업을 켜면 보관 작업도 처음 화면에 나온다');
  // 보관 작업에서 켜면 원래 작업의 목록이 바뀐다
  const viaArchive = await setAccess(archive, helper.id, true);
  assert.deepEqual([viaArchive.body.ok, viaArchive.body.owner, viaArchive.body.document], [true, doc, archive]);
  assert.deepEqual(await allowedIds(doc), [pia.id, helper.id]);
  const ai = await connect(helper.key);
  try {
    assert.notEqual((await call(ai.client, 'read_concept', { document: archive })).ok, false);
    assert.ok((await listedIds(ai.client)).includes(archive), '원래 작업을 켜면 보관 작업도 list_documents 에 나온다');
  } finally {
    await ai.client.close();
  }
  // 보관 작업에 연 알림 연결도 원래 작업에서 끄면 닫힌다
  const onArchive = await listen(archive, pia.key);
  try {
    await until(() => onArchive.state.text.includes(': connected'), '보관 작업의 알림 연결이 열린다');
    assert.equal((await setAccess(doc, pia.id, false)).body.ok, true);
    await until(() => onArchive.state.ended, '보관 작업의 알림 연결이 닫힌다');
  } finally {
    await onArchive.close();
  }
  assert.ok(refusedHttp(await api(`/api/documents/${archive}/concept`, undefined, pia.key)), '원래 작업에서 끄면 보관 작업도 거절');
  assert.ok(refusedHttp(await api(`/api/documents/${doc}/concept`, undefined, pia.key)), '원래 작업도 거절');
  // 보관 작업 자신에는 줄이 없다
  assert.deepEqual(await storage.transaction(archive, (tx) => tx.workAccess(), { readOnly: true }), []);
});

test('작업의 목록을 읽고 바꾸는 것은 이 컴퓨터의 human-1 만 한다. 원격 키, AI 키, 이 컴퓨터가 아닌 Host 와 Origin 은 403 이다. 기본 참여자와 없는 참여자, 없는 작업은 거절한다', async () => {
  const doc = await newWork('목록을 지키는 작업');
  const route = `/api/documents/${doc}/participants`;
  // 원격 사람과 원격 AI 의 키는 local_only 로 거절한다. 켜 둔 작업에서도 그렇다
  assert.equal((await setAccess(doc, pia.id, true)).body.ok, true);
  for (const key of [pia.key, helper.key]) {
    const read = await api(route, undefined, key);
    assert.deepEqual([read.status, read.body.reason], [403, 'local_only'], JSON.stringify(read.body));
    const change = await setAccess(doc, helper.id, true, key);
    assert.deepEqual([change.status, change.body.reason], [403, 'local_only']);
  }
  // 이 컴퓨터의 AI 키도 거절한다(참여자 화면과 같은 검사)
  assert.equal((await api(route, undefined, aiKey)).status, 403);
  assert.equal((await setAccess(doc, helper.id, true, aiKey)).status, 403);
  // 이 컴퓨터가 아닌 Host 와 다른 Origin
  const port = new URL(server.url).port;
  assert.equal(await raw('GET', route, { authorization: `Bearer ${humanKey}`, host: `192.168.0.9:${port}` }), 403);
  assert.equal(await raw('POST', route, { authorization: `Bearer ${humanKey}`, host: `192.168.0.9:${port}` }, { participant: helper.id, allowed: true }), 403);
  assert.equal(await raw('POST', route, { authorization: `Bearer ${humanKey}`, origin: 'http://evil.example' }, { participant: helper.id, allowed: true }), 403);
  assert.equal(await raw('GET', route, { authorization: `Bearer ${humanKey}`, host: new URL(server.url).host }), 200);
  // 거절한 요청은 아무것도 바꾸지 않았다
  assert.deepEqual(await allowedIds(doc), [pia.id]);
  // 기본 참여자는 늘 들어오므로 목록에 넣지 않는다. 없는 참여자, 잘못된 입력, 없는 작업
  for (const id of [HUMAN_ID, AI_ID, 'remote-99']) assert.equal((await setAccess(doc, id, true)).body.error, 'INVALID_INPUT', id);
  assert.equal((await api(route, { participant: pia.id, allowed: 'yes' })).body.error, 'INVALID_INPUT');
  assert.equal((await api(route, { allowed: true })).body.error, 'INVALID_INPUT');
  assert.equal((await setAccess('doc-없음', pia.id, true)).body.error, 'TARGET_NOT_FOUND');
  assert.equal((await api('/api/documents/doc-없음/participants')).body.error, 'TARGET_NOT_FOUND');
  // 엔진도 기본 참여자를 목록에 넣지 않는다
  await assert.rejects(engine.workAccess.set(doc, HUMAN_ID, true));
  // 뺀 원격 참여자는 목록에 나오지 않고 켜지 못한다
  const gone = await api('/api/participants', { kind: 'ai', name: 'Gone' });
  assert.equal((await api(`/api/participants/${gone.body.participant.id}/remove`, {})).body.ok, true);
  assert.ok(!(await listOf(doc)).participants.some((p) => p.id === gone.body.participant.id), '뺀 참여자는 목록에 나오지 않는다');
  assert.equal((await setAccess(doc, gone.body.participant.id, true)).body.error, 'INVALID_INPUT');
});

test('설정의 참여자 줄은 원격 참여자마다 들어올 수 있는 작업 수를 싣는다. 휴지통의 작업과 보관 작업은 세지 않는다. 목록의 줄은 작업과 함께 영구 삭제된다', async () => {
  const p = await api('/api/participants', { kind: 'human', name: 'Counter' });
  const id = p.body.participant.id as string;
  const worksOf = async () => ((await api('/api/participants')).body.participants as Array<{ id: string; works?: number }>).find((r) => r.id === id)!.works;
  assert.equal(await worksOf(), 0);
  const a = await newWork('수 하나');
  const b = await newWork('수 둘');
  for (const d of [a, b]) assert.equal((await setAccess(d, id, true)).body.ok, true);
  assert.equal(await worksOf(), 2);
  // 기본 참여자의 줄에는 싣지 않는다
  const rows = (await api('/api/participants')).body.participants as Array<{ id: string; works?: number }>;
  assert.deepEqual(rows.filter((r) => !r.id.startsWith('remote-')).map((r) => r.works), [undefined, undefined]);
  // 휴지통으로 옮기면 빠지고, 영구 삭제하면 줄도 지운다
  assert.equal((await api(`/api/documents/${b}/trash`, { confirm: true })).body.ok, true);
  assert.equal(await worksOf(), 1);
  assert.equal((await api(`/api/documents/${b}/trash/purge`, { confirm: true })).body.ok, true);
  assert.ok(!(await storage.workAccessRows()).some((r) => r.document === b), '영구 삭제한 작업의 줄은 지운다');
  assert.ok((await storage.workAccessRows()).some((r) => r.document === a && r.participant === id), '남은 작업의 줄은 그대로다');
});
