// 원격 참여자와 참여자를 가르는 커서의 끝에서 끝까지(032 47절, rawdev 2026-12-06). 이 컴퓨터의 사람이 설정의 참여자 화면에서 사람과 AI 를 더하고
// 키를 낸다. 원격 사람은 그 키로 화면을 열어 [Edit] 으로 커서를 쥐고, 원격 AI 는 MCP 로 붙는다. 빼면 키를 거두고 열린 연결을 끊으며, 그 사람이
// 쥔 커서는 화면이 닫힌 뒤 정한 시간이 지나 빈 상태가 된다. 정한 시간은 이 시험에서 짧게 준다(AIC_CURSOR_SCREEN_GRACE_MS).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { runner, story } from '../conformance/helpers.ts';

const GRACE_MS = 400;
let storage: Storage;
let server: CoreServer;
let humanKey: string;
let engine: Engine;
let savedGrace: string | undefined;

before(async () => {
  // 엔진의 커서가 만들어질 때 읽으므로 엔진보다 먼저 정한다
  savedGrace = process.env.AIC_CURSOR_SCREEN_GRACE_MS;
  process.env.AIC_CURSOR_SCREEN_GRACE_MS = String(GRACE_MS);
  storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  humanKey = await auth.issue(HUMAN_ID);
  await auth.issue(AI_ID);
  const plugins = new Map([[story.manifest.id, story]]);
  engine = new Engine(storage, runner, plugins);
  engine.cursorOn = true;
  server = await startCoreServer({ engine, auth, plugins, port: 0 });
});

after(async () => {
  await server.close();
  await storage.close();
  if (savedGrace === undefined) delete process.env.AIC_CURSOR_SCREEN_GRACE_MS;
  else process.env.AIC_CURSOR_SCREEN_GRACE_MS = savedGrace;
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

/** 작업의 알림(SSE)을 연다. 서버가 연결을 끊으면 ended 가 참이 된다. */
async function listen(doc: string, key = humanKey) {
  const res = await fetch(`${server.url}/api/documents/${doc}/events`, { headers: { authorization: `Bearer ${key}` } });
  assert.equal(res.status, 200);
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
  return {
    state,
    of: (kind: string) => [...state.text.matchAll(new RegExp(`event: ${kind}\\ndata: (\\S+)`, 'g'))].map((m) => m[1]),
    close: () => reader.cancel().catch(() => undefined),
  };
}

async function until(check: () => boolean | Promise<boolean>, what: string, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(10);
  }
  assert.fail(`기다렸지만 오지 않았다: ${what}`);
}

async function newWork(title: string): Promise<string> {
  const made = await api('/api/documents', { title, plugin: story.manifest.id });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  return made.body.documentId as string;
}

let rid = 0;
const write = async (doc: string, key: string, name: string) => {
  const latest = (await api(`/api/documents/${doc}/instances`, undefined, key)).body.latest;
  return (await api(`/api/documents/${doc}/operations`, { requestId: `pt-${(rid += 1)}`, base: latest, steps: [{ op: 'node.add', input: { name, kind: '인물' } }] }, key)).body;
};
const cursorOf = async (doc: string, key = humanKey) => (await api(`/api/documents/${doc}/instances`, undefined, key)).body.cursor;
/** 원격 참여자를 그 작업에 들인다(cursor.md 13절 10번). 이 컴퓨터의 사람이 작업 위의 [참여자] 에서 켜는 것과 같다. */
const allow = async (doc: string, participant: string) => {
  const r = await api(`/api/documents/${doc}/participants`, { participant, allowed: true });
  assert.equal(r.body.ok, true, JSON.stringify(r.body));
};

/** Host 머리를 직접 정해 보낸다. fetch 는 Host 를 바꾸지 못한다. */
function rawGet(p: string, headers: Record<string, string>): Promise<number> {
  const u = new URL(server.url);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: u.hostname, port: u.port, path: p, method: 'GET', headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });
}

test('참여자 화면: 목록, 더하기, 새 키, 빼기. 키는 낼 때 한 번만 보인다. 원격 사람과 AI 의 키, 이 컴퓨터가 아닌 Host 는 거절한다. id 는 다시 쓰지 않는다', async () => {
  const listed = await api('/api/participants');
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.participants.map((p: { id: string; local: boolean }) => [p.id, p.local]), [[HUMAN_ID, true], [AI_ID, true]]);
  const added = await api('/api/participants', { kind: 'human', name: 'Mina' });
  assert.deepEqual({ ok: added.body.ok, id: added.body.participant.id, name: added.body.participant.name, active: added.body.participant.active }, { ok: true, id: 'remote-1', name: 'Mina', active: true });
  const key = added.body.key as string;
  assert.ok(key.length > 20);
  assert.ok(!JSON.stringify((await api('/api/participants')).body).includes(key), '목록에는 키를 싣지 않는다');
  // 원격 사람과 AI 의 키는 참여자 화면을 쓰지 못한다
  assert.equal((await api('/api/participants', undefined, key)).status, 403);
  assert.equal((await api('/api/participants', { kind: 'human', name: 'x' }, key)).status, 403);
  const aiAdded = await api('/api/participants', { kind: 'ai', name: 'Helper' });
  assert.equal(aiAdded.body.participant.id, 'remote-2');
  assert.equal((await api('/api/participants', undefined, aiAdded.body.key)).status, 403);
  // 이 컴퓨터가 아닌 주소로 보낸 요청은 사람 키여도 거절한다
  assert.equal(await rawGet('/api/participants', { authorization: `Bearer ${humanKey}`, host: `192.168.0.9:${new URL(server.url).port}` }), 403);
  assert.equal(await rawGet('/api/participants', { authorization: `Bearer ${humanKey}`, host: new URL(server.url).host }), 200);
  // 잘못된 입력
  assert.equal((await api('/api/participants', { kind: 'robot', name: 'x' })).body.error, 'INVALID_INPUT');
  assert.equal((await api(`/api/participants/${HUMAN_ID}/remove`, {})).body.error, 'INVALID_INPUT');
  assert.equal((await api('/api/participants/remote-99/key', {})).body.error, 'TARGET_NOT_FOUND');

  // 원격 사람의 키로 작업을 읽는다. 작업마다 켠 뒤에 들어오고, 처음 요청한 작업에 갈래가 생긴다(cursor.md 13절 10번)
  const doc = await newWork('참여자');
  await allow(doc, 'remote-1');
  assert.equal((await api(`/api/documents/${doc}/instances`, undefined, key)).body.ok, true);
  // 새 키: 옛 키는 곧바로 거절되고, 옛 키로 연 화면의 연결은 끊긴다
  const screen = await listen(doc, key);
  const renewed = await api('/api/participants/remote-1/key', {});
  assert.equal(renewed.body.ok, true);
  assert.notEqual(renewed.body.key, key);
  assert.equal((await api(`/api/documents/${doc}/instances`, undefined, key)).status, 401);
  assert.equal((await api(`/api/documents/${doc}/instances`, undefined, renewed.body.key)).body.ok, true);
  await until(() => screen.state.ended, '옛 키로 연 연결이 끊긴다');
  // 빼기: 키를 모두 거두고 줄은 남긴다. 번호는 다시 쓰지 않는다
  assert.equal((await api('/api/participants/remote-1/remove', {})).body.participant.active, false);
  assert.equal((await api(`/api/documents/${doc}/instances`, undefined, renewed.body.key)).status, 401);
  assert.equal((await api('/api/participants', { kind: 'human', name: 'Next' })).body.participant.id, 'remote-3');
});

test('원격 사람: [Edit] 으로 쥐면 다른 사람의 쓰기와 [Force take back] 은 거절되고 요청이 된다. 붙어 있는 표시와 presence 알림이 간다. 빼면 화면이 닫히고 정한 시간 뒤 빈 상태가 된다', async () => {
  const doc = await newWork('원격 사람');
  const mine = await listen(doc);
  const mina = await api('/api/participants', { kind: 'human', name: 'Mina' });
  const minaKey = mina.body.key as string;
  const minaId = mina.body.participant.id as string;
  await allow(doc, minaId);
  const hers = await listen(doc, minaKey);
  await until(async () => (await api(`/api/documents/${doc}/instances`)).body.presence.length === 2, '두 사람이 붙어 있다');
  const presence = (await api(`/api/documents/${doc}/instances`)).body.presence;
  assert.deepEqual(
    presence.map((r: { participant: string; kind: string; name: string; holding: boolean; self: boolean }) => [r.participant, r.kind, r.holding, r.self]),
    [[HUMAN_ID, 'human', false, true], [minaId, 'human', false, false]],
  );
  assert.equal(presence[1].name, 'Mina');
  assert.ok(mine.of('presence').length >= 2, '붙은 사람이 바뀌면 presence 알림이 간다');

  // Mina 가 [Edit] 으로 쥔다
  const took = await api(`/api/documents/${doc}/cursor`, { action: 'edit' }, minaKey);
  assert.deepEqual({ holder: took.body.cursor.holder, participant: took.body.cursor.participant, name: took.body.cursor.name }, { holder: 'human', participant: minaId, name: 'Mina' });
  const refused = await write(doc, humanKey, '철수');
  assert.equal(refused.reason, 'cursor_with_other_person', JSON.stringify(refused));
  assert.equal(refused.cursor.requested.id, refused.cursorRequest.id, '요청한 사람에게는 기다리는 요청이 보인다');
  const forced = await api(`/api/documents/${doc}/cursor`, { action: 'take' });
  assert.equal(forced.body.reason, 'cursor_with_other_person', '사람이 쥔 커서는 강제로 가져오지 않는다');
  // 쥔 사람의 화면에는 요청이 보인다
  assert.deepEqual((await cursorOf(doc, minaKey)).requests.map((q: { participant: string }) => q.participant), [HUMAN_ID]);
  assert.equal((await cursorOf(doc)).requests, undefined);

  // Mina 를 빼면 화면이 닫히고, 정한 시간이 지난 뒤 빈 상태가 된다
  await api('/api/participants/' + minaId + '/remove', {});
  await until(() => hers.state.ended, 'Mina 의 화면 연결이 끊긴다');
  assert.equal((await cursorOf(doc)).participant, minaId, '곧바로 풀지는 않는다');
  assert.equal((await cursorOf(doc)).requests, undefined);
  await until(async () => (await cursorOf(doc)).holder === null, '정한 시간 뒤 빈 상태가 된다');
  assert.deepEqual((await api(`/api/documents/${doc}/instances`)).body.presence.map((r: { participant: string }) => r.participant), [HUMAN_ID]);
  await until(() => mine.of('cursor').at(-1) === 'empty', '빈 상태 알림');
  // 이제 human-1 이 쓴다
  assert.equal((await write(doc, humanKey, '철수')).ok, true);
  await mine.close();
});

test('화면을 새로 고치는 동안에는 놓이지 않는다. 화면이 모두 닫힌 채 정한 시간이 지나면 빈 상태가 된다', async () => {
  const doc = await newWork('새로 고침');
  let screen = await listen(doc);
  await until(async () => (await api(`/api/documents/${doc}/instances`)).body.presence.length === 1, '화면이 붙었다');
  assert.equal((await api(`/api/documents/${doc}/cursor`, { action: 'edit' })).body.changed, true);
  // 닫고, 코어가 화면이 모두 닫힌 것을 본 뒤 곧 다시 연다
  await screen.close();
  await until(() => engine.presence.people(doc).length === 0, '화면이 모두 닫혔다');
  screen = await listen(doc);
  await sleep(GRACE_MS * 2);
  assert.equal((await cursorOf(doc)).participant, HUMAN_ID, '정한 시간 안에 다시 열면 그대로다');
  await screen.close();
  await until(async () => (await cursorOf(doc)).holder === null, '모두 닫힌 채 정한 시간이 지나면 빈 상태다');
});

test('원격 AI: MCP 로 붙어 빈 커서를 쥔다. 사람의 [Edit] 은 요청이 되어 그 대화의 다음 응답에 한 번 실린다. 원격 사람의 [Force take back] 이 가져오고, AI 를 빼면 연결이 닫힌다', async () => {
  const doc = await newWork('원격 AI');
  const helper = await api('/api/participants', { kind: 'ai', name: 'Helper' });
  const helperId = helper.body.participant.id as string;
  const pia = await api('/api/participants', { kind: 'human', name: 'Pia' });
  const piaKey = pia.body.key as string;
  await allow(doc, helperId);
  await allow(doc, pia.body.participant.id);
  const transport = new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${helper.body.key}` } } });
  const ai = new Client({ name: 'remote-app', version: '1.0' });
  await ai.connect(transport);
  const call = async (tool: string, args: Record<string, unknown>) => {
    const r = (await ai.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> };
    const text = r.content[0].text;
    return text.startsWith('{') ? JSON.parse(text) : { text };
  };
  const described = await call('describe_document', { document: doc });
  assert.equal(described.cursor.holder, null);
  const latest = async () => (await api(`/api/documents/${doc}/instances`)).body.latest;
  let r = await call('apply_operation', { document: doc, request_id: 'ra-1', base_revision: await latest(), steps: [{ op: 'node.add', input: { name: '철수', kind: '인물' } }] });
  assert.equal(r.ok, true, JSON.stringify(r));
  const held = await cursorOf(doc);
  assert.deepEqual({ holder: held.holder, participant: held.participant, label: held.label }, { holder: 'ai', participant: helperId, label: 'remote-app (conversation 1)' });
  const row = (await api(`/api/documents/${doc}/instances`)).body.presence.find((p: { kind: string }) => p.kind === 'ai');
  assert.deepEqual({ participant: row.participant, name: row.name, holding: row.holding }, { participant: helperId, name: 'Helper', holding: true });

  // Pia 의 [Edit] 은 가져오지 않고 그 대화에 요청을 접수한다
  const asked = await api(`/api/documents/${doc}/cursor`, { action: 'edit' }, piaKey);
  assert.equal(asked.body.reason, 'cursor_with_ai', JSON.stringify(asked.body));
  const next = await call('read_changes', { document: doc });
  assert.match(next.text, /Pia asked for the cursor on work .+\. Finish what you are doing and call done, or ask your user\./);
  const again = await call('read_changes', { document: doc });
  assert.doesNotMatch(again.text, /asked for the cursor/, '한 번만 싣는다');
  const pending = await call('describe_document', { document: doc });
  assert.deepEqual(pending.cursor.requests.map((q: { name: string }) => q.name), ['Pia'], '답하기 전까지 describe_document 의 cursor 에 남는다');

  // Pia 가 [Force take back] 으로 가져온다. AI 의 다음 쓰기는 누가 가져갔는지 알린다
  const forced = await api(`/api/documents/${doc}/cursor`, { action: 'take' }, piaKey);
  assert.deepEqual({ taken: forced.body.taken, name: forced.body.cursor.name }, { taken: true, name: 'Pia' });
  r = await call('apply_operation', { document: doc, request_id: 'ra-2', base_revision: await latest(), steps: [{ op: 'node.add', input: { name: '영희', kind: '인물' } }] });
  assert.equal(r.reason, 'cursor_taken');
  assert.match(r.summary, /^The person took the cursor \(Pia pressed Force take back\)\./);

  // Pia 가 돌려준 뒤 AI 가 다시 읽고 쓰면 쥔다. AI 를 빼면 연결이 닫혀 곧바로 빈 상태가 된다
  assert.equal((await api(`/api/documents/${doc}/cursor`, { action: 'done' }, piaKey)).body.changed, true);
  await call('read_changes', { document: doc });
  r = await call('apply_operation', { document: doc, request_id: 'ra-3', base_revision: await latest(), steps: [{ op: 'node.add', input: { name: '민수', kind: '인물' } }] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((await cursorOf(doc)).holder, 'ai');
  await api(`/api/participants/${helperId}/remove`, {});
  assert.equal((await cursorOf(doc)).holder, null);
  await assert.rejects(call('read_changes', { document: doc }));
  await ai.close().catch(() => undefined);
});
