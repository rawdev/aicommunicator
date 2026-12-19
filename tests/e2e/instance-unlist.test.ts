// 지운 화면을 목록에서 빼기(instances-and-switching.md 9절, rawdev 2026-12-19)의 끝에서 끝까지. 사람은 실제 호스트 API(POST instance-unlist)로 한다.
// 빼기는 인스턴스 record 에 unlisted 를 다는 공통 revision 하나이고 그 화면의 record 와 history 는 그대로다. 하나와 여럿 빼기, 거절 세 가지(지우지
// 않은 화면, 보관 작업으로 옮긴 화면, 이미 뺀 화면)와 하나라도 걸리면 아무것도 바꾸지 않는 것, AI 키의 403, describe_document 의 목록과 수, 되살리기
// 거절, 그때의 이력 읽기, restore 가 뺀 화면을 되돌리지 않는 것을 본다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { OperationOk } from '@aic/protocol';
import { AI_ID, Auth, COMMON, Engine, HUMAN_ID, openStorage, type InstanceContent, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { runner, story } from '../conformance/helpers.ts';
import { contentFixture } from '../fixtures/content-fixture.ts';

process.env.AIC_NO_BROWSER = '1';

let storage: Storage;
let server: CoreServer;
let engine: Engine;
let aiKey: string;
let humanKey: string;
let dataDir: string;
let n = 0;
const rid = () => `iu-${(n += 1)}`;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-instance-unlist-'));
  storage = await openStorage(`sqlite:${path.join(dataDir, 'aic.sqlite')}`);
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([story, contentFixture].map((p) => [p.manifest.id, p]));
  engine = new Engine(storage, runner, plugins);
  server = await startCoreServer({ engine, auth, plugins, port: 0 });
});

after(async () => {
  await server.close();
  await storage.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const ai = (doc: string) => ({ documentId: doc, participant: AI_ID, tool: { name: 'test-ai' } });
const fetchApi = (p: string, body?: unknown, key = humanKey) =>
  fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const api = async (p: string, body?: unknown, key = humanKey) => (await fetchApi(p, body, key)).json();
const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;
const unlist = async (doc: string, instances: string[]) => api(`/api/documents/${doc}/instance-unlist`, { requestId: rid(), base: await latestOf(doc), instances });
const removeMany = async (doc: string, instances: string[]) => {
  const out = await api(`/api/documents/${doc}/instance-active`, { requestId: rid(), base: await latestOf(doc), instances, active: false });
  assert.equal(out.ok, true, JSON.stringify(out));
  return out as OperationOk;
};
async function humanSwitch(doc: string, to: string) {
  const out = await api(`/api/documents/${doc}/switch`, { requestId: rid(), base: await latestOf(doc), to });
  assert.equal(out.switched, true, JSON.stringify(out));
}
async function humanOp(doc: string, steps: unknown[]) {
  const out = await api(`/api/documents/${doc}/operations`, { requestId: rid(), base: await latestOf(doc), steps });
  assert.equal(out.ok, true, JSON.stringify(out));
  return out as OperationOk;
}
async function aiMerge(doc: string) {
  const out = await engine.apply(ai(doc), { requestId: rid(), base: await latestOf(doc), steps: [] });
  assert.equal(out.ok, true, JSON.stringify(out));
}
async function addInstance(doc: string, input: { package: string; title: string }): Promise<string> {
  const out = (await engine.addInstance(ai(doc), { requestId: rid(), base: await latestOf(doc), ...input })) as OperationOk & { instance: string };
  assert.equal(out.ok, true, JSON.stringify(out));
  return out.instance;
}
const instanceContent = (doc: string, id: string) => storage.transaction(doc, async (tx) => (await engine.instanceRecord(tx, id))!.content as InstanceContent);
const ownedBy = (doc: string, id: string) =>
  storage.transaction(doc, async (tx) => [...(await engine.history.commonState(tx)).values()].filter((r) => r.owner === id).map((r) => ({ id: r.id, type: r.type, content: r.content })));
async function connect() {
  const client = new Client({ name: 'instance-unlist', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  return client;
}
type Item = { type: string; text?: string };
const callText = async (c: Client, tool: string, args: Record<string, unknown>) => ((await c.callTool({ name: tool, arguments: args })) as { content: Item[] }).content[0].text!;
const call = async (c: Client, tool: string, args: Record<string, unknown>) => JSON.parse(await callText(c, tool, args));

test('사람이 지운 화면을 하나와 여럿 목록에서 뺀다. 화면의 record 와 이력은 남고, 목록과 수에서 빠지며 되살리지 않는다', async () => {
  const made = await api('/api/documents', { title: '목록에서 빼기', plugin: 'aic.story' });
  const doc = made.documentId as string;
  const p2 = await addInstance(doc, { package: 'aic.fixture-content', title: '쪽지' });
  const p3 = await addInstance(doc, { package: 'aic.story', title: '셋' });
  const p4 = await addInstance(doc, { package: 'aic.story', title: '넷' });
  const p5 = await addInstance(doc, { package: 'aic.story', title: '다섯' });
  // 사람이 p2 에 쪽지를 쓰고 돌아온다. 그때의 이력을 뒤에서 읽는다
  await humanSwitch(doc, p2);
  const wrote = await humanOp(doc, [{ op: 'note.add', input: { text: '남길 쪽지' } }]);
  await aiMerge(doc);
  await humanSwitch(doc, 'p1');
  const beforeRemove = await latestOf(doc);
  await removeMany(doc, [p2, p3]);
  const owned = await ownedBy(doc, p2);
  const client = await connect();
  try {
    // AI 키는 서버가 403 으로 막는다. 엔진도 사람인지 다시 본다. AI 의 도구는 없다
    // 빼기 전에는 지운 화면 둘이 수와 목록에 있다
    assert.equal((await call(client, 'describe_document', { document: doc })).archivedCount, 2);
    assert.deepEqual((await call(client, 'describe_document', { document: doc, archived: true })).archived.map((i: { id: string }) => i.id), [p2, p3]);
    const base = await latestOf(doc);
    assert.equal((await fetchApi(`/api/documents/${doc}/instance-unlist`, { requestId: rid(), base, instances: [p2] }, aiKey)).status, 403);
    const byAi = await engine.unlistInstances(ai(doc), { requestId: rid(), base, instances: [p2] });
    assert.deepEqual([byAi.ok, !byAi.ok && byAi.error, !byAi.ok && byAi.reason], [false, 'PERMISSION_DENIED', 'person_only']);
    const tools = (await client.listTools()).tools.map((t) => t.name);
    assert.ok(!tools.some((t) => t.includes('unlist')), tools.join(', '));
    assert.equal(await latestOf(doc), base);

    // 모양이 틀리거나 없는 화면이면 아무것도 바꾸지 않는다
    assert.equal((await unlist(doc, [])).error, 'INVALID_INPUT');
    assert.equal((await unlist(doc, ['p99'])).error, 'TARGET_NOT_FOUND');
    // 지우지 않은 화면이 하나라도 있으면 모두 빼지 않는다
    const active = await unlist(doc, [p2, p4]);
    assert.deepEqual([active.ok, active.error, active.reason], [false, 'INVALID_STATE', 'instances_refused']);
    assert.deepEqual(active.details.refused, [{ instance: p4, reason: 'instance_active' }]);
    assert.equal(await latestOf(doc), base, '거절한 요청은 아무것도 바꾸지 않았다');
    assert.equal((await instanceContent(doc, p2)).unlisted, undefined);

    // 하나 빼기. 인스턴스 record 에 unlisted 를 다는 공통 revision 하나이고 그 화면의 record 는 그대로다
    const one = await unlist(doc, [p2]);
    assert.equal(one.ok, true, JSON.stringify(one));
    assert.equal(one.summary, `Removed screens taken out of the list: ${p2} "쪽지"`);
    assert.deepEqual(one.instances, [p2]);
    const row = await storage.transaction(doc, async (tx) => ({ rev: await tx.revision(one.revision), changes: await tx.changesOf(one.revision) }));
    assert.deepEqual([row.rev!.kind, row.rev!.branch], ['instance', COMMON]);
    assert.deepEqual(row.rev!.cause, { unlistInstances: { instances: [p2] } });
    assert.deepEqual(row.changes.map((c) => [c.record, (c.before as InstanceContent).unlisted, (c.after as InstanceContent).unlisted, (c.after as InstanceContent).active]), [[p2, undefined, true, false]]);
    assert.deepEqual(await ownedBy(doc, p2), owned, '그 화면의 record 는 지우지 않는다');

    // 이미 뺀 화면이 들어 있으면 모두 빼지 않는다
    const already = await unlist(doc, [p2, p3]);
    assert.deepEqual([already.ok, already.reason, already.details.refused], [false, 'instances_refused', [{ instance: p2, reason: 'unlisted' }]]);
    assert.equal((await instanceContent(doc, p3)).unlisted, undefined);

    // 보관 작업으로 옮긴 화면은 빼지 않는다
    const moved = await api(`/api/documents/${doc}/archive`, { requestId: rid(), base: await latestOf(doc), instances: [p4], moveId: 'unlist-move' });
    assert.equal(moved.ok, true, JSON.stringify(moved));
    const movedOut = await unlist(doc, [p4]);
    assert.deepEqual([movedOut.ok, movedOut.reason, movedOut.details.refused], [false, 'instances_refused', [{ instance: p4, reason: 'moved' }]]);

    // 여럿 빼기는 revision 하나다
    await removeMany(doc, [p5]);
    const many = await unlist(doc, [p3, p5]);
    assert.equal(many.ok, true, JSON.stringify(many));
    assert.equal(many.summary, `Removed screens taken out of the list: ${p3} "셋", ${p5} "다섯"`);
    assert.deepEqual((await storage.transaction(doc, (tx) => tx.changesOf(many.revision))).map((c) => c.record), [p3, p5]);

    // 화면이 읽는 목록에는 표시와 함께 남는다(id 로 찾는 곳이 그대로 찾는다). 화면은 표시가 있는 것을 지운 화면 칸에 두지 않는다
    const listed = (await api(`/api/documents/${doc}/instances`)).instances as Array<{ id: string; removed?: true; unlisted?: true }>;
    assert.deepEqual(listed.filter((i) => i.unlisted).map((i) => [i.id, i.removed]), [[p2, true], [p3, true], [p5, true]]);
    // describe_document 의 지운 화면 목록과 수에서 빠진다
    const described = await call(client, 'describe_document', { document: doc });
    assert.equal(described.archivedCount, undefined, '0 이면 싣지 않는다');
    assert.ok(!described.screensText.includes('Archived screens'), described.screensText);
    const archived = await call(client, 'describe_document', { document: doc, archived: true });
    assert.deepEqual(archived.archived, []);
    assert.deepEqual(archived.movedScreens.map((i: { id: string }) => i.id), [p4]);

    // 되살리지 않는다. AI 의 restore_instance 도 사람의 [되살리기] 도 거절한다
    const back = await call(client, 'restore_instance', { document: doc, request_id: rid(), base_revision: await latestOf(doc), instance: p2 });
    assert.deepEqual([back.ok, back.error, back.reason], [false, 'INVALID_STATE', 'unlisted']);
    const hostBack = await api(`/api/documents/${doc}/instance-active`, { requestId: rid(), base: await latestOf(doc), instance: p3, active: true });
    assert.deepEqual([hostBack.ok, hostBack.error, hostBack.reason], [false, 'INVALID_STATE', 'unlisted']);
    assert.equal((await instanceContent(doc, p3)).active, false);

    // 그때의 이력과 id 로 읽기는 지운 화면처럼 된다
    const history = await call(client, 'read_history', { document: doc, at: wrote.revision });
    assert.equal(history.instance, p2);
    assert.ok(history.state.includes('남길 쪽지'), history.state);
    const read = await callText(client, 'read_concept', { document: doc, instance: p2 });
    assert.ok(read.includes('남길 쪽지'), read);
    // AI 는 read_changes 로 뺀 것을 안다
    assert.match(await callText(client, 'read_changes', { document: doc, since: base }), /Removed screens taken out of the list/);

    // 지우기 전 revision 으로 되돌려도 인스턴스 record 는 되돌리지 않으므로 뺀 화면은 돌아오지 않는다(history-and-merge.md 4절 4번)
    const restored = await api(`/api/documents/${doc}/restore`, { requestId: rid(), base: await latestOf(doc), to: beforeRemove });
    assert.equal(restored.ok, true, JSON.stringify(restored));
    const restoreChanges = await storage.transaction(doc, (tx) => tx.changesOf(restored.revision));
    assert.ok(restoreChanges.every((c) => c.type !== 'instance'), JSON.stringify(restoreChanges));
    for (const id of [p2, p3, p5]) {
      const c = await instanceContent(doc, id);
      assert.deepEqual([id, c.active, c.unlisted], [id, false, true]);
    }
    assert.equal((await call(client, 'describe_document', { document: doc })).archivedCount, undefined);
  } finally {
    await client.close();
  }
});
