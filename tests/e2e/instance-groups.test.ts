// 화면 그룹과 여러 화면 지우기(032 43.2절, rawdev 2026-11-30)의 끝에서 끝까지. 사람은 실제 호스트 API(POST groups, POST instance-active 의
// instances)로 그룹을 만들고 바꾸고 화면을 여럿 지우며, AI 는 MCP 의 add_instance { group } 으로 그룹을 제안만 한다. 그룹을 바꾸는 일은 모두 kind
// instance 인 공통 revision 하나다. AI 의 화면 목록(describe_document)은 활성 화면만 그룹별로 싣고 지운 화면은 수만 싣는다(43.5절).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { OperationOk } from '@aic/protocol';
import { AI_ID, Auth, COMMON, Engine, Generations, HUMAN_ID, openStorage, Reads, ScreenGroups, type InstanceContent, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { GUIDE } from '../../packages/core/src/mcp/mcp.ts';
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
const rid = () => `ig-${(n += 1)}`;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-instance-groups-'));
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
/** 사람이 화면 목록에서 그룹을 바꾼다. 기준은 지금 마지막 revision 이다. */
const groups = async (doc: string, body: Record<string, unknown>) => api(`/api/documents/${doc}/groups`, { requestId: rid(), base: await latestOf(doc), ...body });
const removeMany = async (doc: string, instances: string[], extra: Record<string, unknown> = {}) =>
  api(`/api/documents/${doc}/instance-active`, { requestId: rid(), base: await latestOf(doc), instances, active: false, ...extra });
const screens = async (doc: string) => api(`/api/documents/${doc}/instances`);
async function work(title: string): Promise<string> {
  const made = await api('/api/documents', { title, plugin: 'aic.story' });
  assert.ok(made.documentId, JSON.stringify(made));
  return made.documentId as string;
}
async function addInstance(doc: string, input: { package?: string; title?: string; group?: string }) {
  const out = (await engine.addInstance(ai(doc), { requestId: rid(), base: await latestOf(doc), ...input })) as OperationOk & { instance: string };
  assert.equal(out.ok, true, JSON.stringify(out));
  return out;
}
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
const revisionOf = (doc: string, rev: string) => storage.transaction(doc, async (tx) => ({ rev: (await tx.revision(rev))!, changes: await tx.changesOf(rev) }));
const groupOf = async (doc: string, instance: string) => ((await storage.transaction(doc, async (tx) => (await engine.instanceRecord(tx, instance))!.content)) as InstanceContent).group ?? null;
async function connect() {
  const client = new Client({ name: 'instance-groups', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  return client;
}
const call = async (c: Client, tool: string, args: Record<string, unknown>) => JSON.parse(((await c.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text);

test('사람이 그룹을 만들고, 이름을 바꾸고, 화면을 넣고 빼고, 차례를 바꾸고, 푼다. 모두 kind instance 인 공통 revision 하나씩이다. AI 키는 403 이고 엔진도 사람만 받는다', async () => {
  const doc = await work('그룹');
  const p2 = (await addInstance(doc, { package: 'aic.story', title: '둘째' })).instance;
  const p3 = (await addInstance(doc, { package: 'aic.fixture-content', title: '쪽지' })).instance;

  // AI 키는 서버가 403 으로 막고, 엔진도 사람인지 다시 본다. 아무것도 바뀌지 않는다
  const base = await latestOf(doc);
  const byKey = await fetchApi(`/api/documents/${doc}/groups`, { requestId: rid(), base, action: 'add', name: '1화' }, aiKey);
  assert.equal(byKey.status, 403);
  const byAi = await new ScreenGroups(engine).change(ai(doc), { requestId: rid(), base, action: 'add', name: '1화' });
  assert.deepEqual([byAi.ok, !byAi.ok && byAi.error, !byAi.ok && byAi.reason], [false, 'PERMISSION_DENIED', 'person_only']);
  assert.equal(await latestOf(doc), base);

  // 만들면서 화면을 넣는다. 그룹 record 와 인스턴스 record 를 바꾸는 공통 revision 하나다
  const added = await groups(doc, { action: 'add', name: '1화', instances: [p2] });
  assert.equal(added.ok, true, JSON.stringify(added));
  const g1 = added.group as string;
  assert.match(g1, /^g\d+$/);
  assert.equal(added.summary, `Group added: ${g1} "1화", with ${p2}`);
  const row = await revisionOf(doc, added.revision);
  assert.deepEqual([row.rev.kind, row.rev.branch], ['instance', COMMON]);
  assert.deepEqual(row.rev.cause, { addGroup: { group: g1, name: '1화', instances: [p2] } });
  assert.deepEqual(row.changes.map((c) => [c.record, c.type, c.owner]), [[g1, 'group', null], [p2, 'instance', null]]);
  assert.equal(await groupOf(doc, p2), g1);
  let s = await screens(doc);
  assert.deepEqual(s.groups, [{ id: g1, name: '1화', order: 1, suggested: false, instances: [p2] }]);
  assert.deepEqual(s.instances.map((i: { id: string; group: string | null }) => [i.id, i.group]), [['p1', null], [p2, g1], [p3, null]]);

  // 같은 이름의 그룹은 만들지 않는다. 빈 이름과 모르는 action 은 모양 거절이다
  const same = await groups(doc, { action: 'add', name: ' 1화 ' });
  assert.deepEqual([same.ok, same.error, same.reason], [false, 'INVALID_INPUT', 'group_name_taken']);
  assert.deepEqual([(await groups(doc, { action: 'add', name: ' ' })).error, (await groups(doc, { action: 'paint' })).error], ['INVALID_INPUT', 'INVALID_INPUT']);

  // 이름 바꾸기
  const renamed = await groups(doc, { action: 'rename', group: g1, name: '첫 화' });
  assert.equal(renamed.ok, true, JSON.stringify(renamed));
  assert.deepEqual((await revisionOf(doc, renamed.revision)).rev.cause, { renameGroup: { group: g1, from: '1화', name: '첫 화' } });

  // 둘째 그룹에 p3 를 넣고 p2 를 그룹 밖으로 뺀다
  const g2 = (await groups(doc, { action: 'add', name: '2화' })).group as string;
  const moved = await groups(doc, { action: 'move', instances: [p3], group: g2 });
  assert.equal(moved.ok, true, JSON.stringify(moved));
  assert.deepEqual((await revisionOf(doc, moved.revision)).rev.cause, { moveToGroup: { instances: [p3], group: g2, name: '2화' } });
  const out = await groups(doc, { action: 'move', instances: [p2], group: null });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.summary, `Screens taken out of their groups: ${p2}`);
  assert.equal(await groupOf(doc, p2), null);
  // 이미 그 그룹에 있으면 바꿀 것이 없다
  assert.equal((await groups(doc, { action: 'move', instances: [p3], group: g2 })).error, 'INVALID_INPUT');

  // 차례: 그룹 전체를 새 차례로 보낸다. 빠진 그룹이 있으면 거절한다
  const ordered = await groups(doc, { action: 'order', groups: [g2, g1] });
  assert.equal(ordered.ok, true, JSON.stringify(ordered));
  s = await screens(doc);
  assert.deepEqual(s.groups.map((g: { id: string; order: number }) => [g.id, g.order]), [[g2, 1], [g1, 2]]);
  assert.equal((await groups(doc, { action: 'order', groups: [g2] })).error, 'INVALID_INPUT');

  // 풀기: 그룹 record 만 지우고 그 화면은 그룹 밖으로 간다. 화면의 record 는 그대로다
  const ownedBefore = await storage.transaction(doc, async (tx) => [...(await engine.history.commonState(tx)).values()].filter((r) => r.owner === p3).length);
  const removed = await groups(doc, { action: 'remove', group: g2 });
  assert.equal(removed.ok, true, JSON.stringify(removed));
  assert.equal(removed.summary, `Group removed: ${g2} "2화". Its screens ${p3} are now outside groups`);
  assert.deepEqual((await revisionOf(doc, removed.revision)).rev.cause, { removeGroup: { group: g2, name: '2화', instances: [p3] } });
  assert.equal(await groupOf(doc, p3), null);
  assert.equal(await storage.transaction(doc, async (tx) => [...(await engine.history.commonState(tx)).values()].filter((r) => r.owner === p3).length), ownedBefore);
  assert.deepEqual((await screens(doc)).groups.map((g: { id: string }) => g.id), [g1]);
  assert.equal((await groups(doc, { action: 'rename', group: g2, name: '없음' })).reason, 'group_unknown');

  // AI 에게는 그룹을 바꾸는 도구가 없고, AI 의 되돌리기(restore)는 그룹 record 를 건드리지 않는다
  const client = await connect();
  try {
    const listed = (await client.listTools()).tools;
    const tools = listed.map((t) => t.name);
    assert.ok(!tools.some((t) => /group/.test(t)), tools.join(', '));
    // 그룹을 넣는 법은 add_instance 의 group 칸에, 사람만 확정한다는 것은 안내문에 있다(draft_guide_split.md 부록 A)
    const group = ((listed.find((t) => t.name === 'add_instance')!.inputSchema.properties ?? {}) as Record<string, { description?: string }>).group.description ?? '';
    assert.match(group, /an existing group id or name from groups of describe_document, or a short new name\. A new name makes a group suggested by you, which the person confirms/);
    assert.ok(GUIDE.includes('Only the person removes and restores screens, confirms new groups and moves screens to the archive work.'), GUIDE);
    const restored = await engine.restore(ai(doc), { requestId: rid(), base: await latestOf(doc), to: base });
    assert.equal(restored.ok, true, JSON.stringify(restored));
    const touched = await storage.transaction(doc, (tx) => tx.changesOf((restored as OperationOk).revision));
    assert.ok(touched.every((c) => c.type !== 'group' && c.type !== 'instance'), JSON.stringify(touched));
    assert.deepEqual((await screens(doc)).groups.map((g: { id: string }) => g.id), [g1]);
  } finally {
    await client.close();
  }
});

test('AI 의 add_instance { group }: 있는 그룹의 id 나 이름이면 그 그룹에 넣고, 새 이름이면 AI 가 제안한 그룹을 만든다. 사람이 확정하거나 푼다', async () => {
  const doc = await work('AI 의 그룹');
  const g1 = (await groups(doc, { action: 'add', name: '1화', instances: ['p1'] })).group as string;
  const client = await connect();
  try {
    const add = async (args: Record<string, unknown>) => call(client, 'add_instance', { document: doc, request_id: rid(), base_revision: await latestOf(doc), package: 'aic.story', ...args });
    // 있는 그룹의 id
    const byId = await add({ title: '장면 A', group: g1 });
    assert.equal(byId.ok, true, JSON.stringify(byId));
    assert.ok(byId.summary.endsWith(` in group ${g1} "1화"`), byId.summary);
    assert.equal(await groupOf(doc, byId.instance), g1);
    // 같은 이름
    const byName = await add({ title: '장면 B', group: '1화' });
    assert.equal(await groupOf(doc, byName.instance), g1);
    // 새 이름은 제안 그룹을 만든다. 그룹 record 와 인스턴스가 한 revision 이다
    const suggested = await add({ title: '컷 1', group: '2화 컷' });
    assert.equal(suggested.ok, true, JSON.stringify(suggested));
    const g2 = await groupOf(doc, suggested.instance);
    assert.ok(g2 && g2 !== g1);
    assert.ok(suggested.summary.endsWith(`. Suggested a new group ${g2} "2화 컷" for it. The person confirms it`), suggested.summary);
    const row = await revisionOf(doc, suggested.revision);
    assert.deepEqual(row.changes.map((c) => [c.record, c.type]), [[g2, 'group'], [suggested.instance, 'instance'], ...row.changes.slice(2).map((c) => [c.record, c.type])]);
    assert.deepEqual((row.rev.cause as { addInstance: object }).addInstance, { instance: suggested.instance, package: 'aic.story', title: '컷 1', group: g2, suggestedGroup: true });
    // 그룹 id 모양인데 없는 그룹은 잘못 적은 것으로 보고 거절한다. 아무것도 바뀌지 않는다
    const before = await latestOf(doc);
    const unknown = await add({ group: 'g99' });
    assert.deepEqual([unknown.ok, unknown.error, unknown.reason], [false, 'TARGET_NOT_FOUND', 'group_unknown']);
    assert.equal(await latestOf(doc), before);

    // AI 의 화면 목록은 그룹별이고 제안 그룹을 그렇다고 적는다
    const described = await call(client, 'describe_document', { document: doc });
    assert.deepEqual(described.groups.map((g: { id: string; suggested: boolean; instances: string[] }) => [g.id, g.suggested, g.instances]), [[g1, false, ['p1', byId.instance, byName.instance]], [g2, true, [suggested.instance]]]);
    assert.ok(described.screensText.includes(`- Group ${g2} "2화 컷" (suggested by the AI, the person has not confirmed it): ${suggested.instance} 컷 1 (aic.story)`), described.screensText);
    // 지운 화면과 옮긴 화면이 없으면 그 칸을 싣지 않는다(2026-12-10)
    assert.deepEqual([described.archivedCount, described.moved], [undefined, undefined]);

    // 사람이 확정한다. 확정한 그룹을 다시 확정하면 거절이다
    const confirmed = await groups(doc, { action: 'confirm', group: g2 });
    assert.equal(confirmed.ok, true, JSON.stringify(confirmed));
    assert.deepEqual((await revisionOf(doc, confirmed.revision)).rev.cause, { confirmGroup: { group: g2, name: '2화 컷' } });
    assert.equal((await screens(doc)).groups.find((g: { id: string }) => g.id === g2).suggested, false);
    assert.equal((await groups(doc, { action: 'confirm', group: g2 })).error, 'INVALID_INPUT');
    // 또 하나 제안하고 사람이 푼다([풀기] 는 그룹 지우기와 같다)
    const third = await add({ title: '컷 2', group: '버릴 그룹' });
    const g3 = await groupOf(doc, third.instance);
    const undone = await groups(doc, { action: 'remove', group: g3 });
    assert.equal(undone.ok, true, JSON.stringify(undone));
    assert.equal(await groupOf(doc, third.instance), null);
    // AI 는 read_changes 로 사람이 그룹을 바꾼 것을 안다
    const changes = ((await client.callTool({ name: 'read_changes', arguments: { document: doc, since: before } })) as { content: Array<{ text: string }> }).content[0].text;
    assert.ok(changes.includes(`Group confirmed: ${g2} "2화 컷"`), changes);
  } finally {
    await client.close();
  }
});

test('여러 화면 지우기: revision 하나다. 하나라도 41.2절의 거절에 걸리면 아무것도 바꾸지 않고 걸린 화면과 까닭을 모두 돌려준다', async () => {
  const doc = await work('여러 화면');
  const p2 = (await addInstance(doc, { package: 'aic.story', title: '둘' })).instance;
  const p3 = (await addInstance(doc, { package: 'aic.story', title: '셋' })).instance;
  const p4 = (await addInstance(doc, { package: 'aic.story', title: '넷' })).instance;
  // p3 에 사람이 쓴 것이 아직 공통에 들지 않았다. p4 에서 AI 가 시작한 생성이 끝나지 않았다(생성에는 장면이 있어야 한다)
  await humanSwitch(doc, p4);
  await humanOp(doc, [{ op: 'row.add', input: { list: 'scene', lines: ['넷의 장면'] } }]);
  await aiMerge(doc);
  // 생성을 먼저 시작한다. AI 의 요청은 사람의 변경을 합치므로 사람이 p3 에 쓴 것은 그 뒤에 둔다
  const gens = new Generations(engine, new Reads(engine));
  const g = await gens.begin(ai(doc), { requestId: rid(), base: await latestOf(doc), scope: null, medium: 'text', instance: p4 });
  assert.ok(g.ok, JSON.stringify(g));
  await humanSwitch(doc, p3);
  await humanOp(doc, [{ op: 'row.add', input: { list: 'scene', lines: ['장면'] } }]);
  await humanSwitch(doc, 'p1');

  // 지금 고치는 화면, 합치지 않은 변경, 끝나지 않은 생성을 한 번에 알린다
  const base = await latestOf(doc);
  const refused = await removeMany(doc, ['p1', p2, p3, p4]);
  assert.deepEqual([refused.ok, refused.error, refused.reason], [false, 'INVALID_STATE', 'instances_refused']);
  // 남는 화면이 없으므로 모두 last_instance 다(41.2절 표의 차례에서 맨 앞)
  assert.deepEqual(refused.details.refused.map((r: { instance: string; reason: string }) => [r.instance, r.reason]), [['p1', 'last_instance'], [p2, 'last_instance'], [p3, 'last_instance'], [p4, 'last_instance']]);
  const some = await removeMany(doc, ['p1', p2, p3, p4].slice(0, 4).filter((id) => id !== p2));
  assert.deepEqual(some.details.refused.map((r: { instance: string; reason: string }) => [r.instance, r.reason]), [['p1', 'editing_instance'], [p3, 'pending_changes'], [p4, 'generation_open']]);
  assert.deepEqual(some.details.refused[2].openGenerations.map((x: { id: string }) => x.id), [g.generation]);
  assert.ok(some.summary.startsWith('Screens were not removed. Nothing was changed.'), some.summary);
  assert.equal(await latestOf(doc), base, '거절은 아무것도 바꾸지 않았다');

  // AI 키는 403 이고 엔진도 사람만 받는다
  assert.equal((await fetchApi(`/api/documents/${doc}/instance-active`, { requestId: rid(), base, instances: [p2], active: false }, aiKey)).status, 403);
  const byAi = await engine.deactivateInstances(ai(doc), { requestId: rid(), base, instances: [p2] });
  assert.deepEqual([byAi.ok, !byAi.ok && byAi.reason], [false, 'person_only']);
  // 되살리기는 하나씩이다. instances 는 지우기에만 쓴다
  assert.equal((await api(`/api/documents/${doc}/instance-active`, { requestId: rid(), base, instances: [p2], active: true })).error, 'INVALID_INPUT');

  // 까닭을 푼다. 합치고, closeGenerations 로 생성을 함께 닫는다. 지금 고치는 화면은 화면이 빼고 보낸다
  await aiMerge(doc);
  const done = await removeMany(doc, [p2, p3, p4], { closeGenerations: true });
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(done.summary, `Screens removed: ${p2} "둘", ${p3} "셋", ${p4} "넷". Closed 1 unfinished generations`);
  const row = await revisionOf(doc, done.revision);
  assert.deepEqual([row.rev.kind, row.rev.branch], ['instance', COMMON]);
  assert.deepEqual(row.rev.cause, { deactivateInstances: { instances: [p2, p3, p4], closedGenerations: [g.generation] } });
  assert.deepEqual(row.changes.map((c) => [c.record, (c.after as InstanceContent).active]), [[p2, false], [p3, false], [p4, false]]);
  // 이미 지운 화면을 다시 지우면 INVALID_INPUT 이다
  assert.equal((await removeMany(doc, [p2])).error, 'INVALID_INPUT');

  // AI 의 화면 목록은 활성 화면만이고 지운 화면은 수만 싣는다. archived: true 면 목록을 싣는다
  const client = await connect();
  try {
    const described = await call(client, 'describe_document', { document: doc });
    assert.deepEqual(described.instances.map((i: { id: string }) => i.id), ['p1']);
    assert.equal(described.archivedCount, 3);
    assert.ok(described.screensText.includes('Archived screens: 3 (pass archived: true to describe_document to list them)'), described.screensText);
    assert.equal(described.archived, undefined);
    const all = await call(client, 'describe_document', { document: doc, archived: true });
    assert.deepEqual(all.archived.map((i: { id: string; title: string; group: string | null }) => [i.id, i.title, i.group]), [[p2, '둘', null], [p3, '셋', null], [p4, '넷', null]]);
    assert.ok(all.screensText.includes(`- ${p3} 셋 (aic.story), not in a group`), all.screensText);
  } finally {
    await client.close();
  }
});
