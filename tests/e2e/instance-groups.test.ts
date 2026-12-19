// 화면 그룹과 여러 화면 지우기(032 43.2절, rawdev 2026-11-30)의 끝에서 끝까지. 사람은 실제 호스트 API(POST groups, POST instance-active 의
// instances)로 그룹을 만들고 바꾸고 화면을 여럿 지우며, AI 는 MCP 의 add_instance { group } 으로 그룹을 제안만 한다. 그룹을 바꾸는 일은 모두 kind
// instance 인 공통 revision 하나다. AI 의 화면 목록(describe_document)은 활성 화면만 그룹별로 싣고 지운 화면은 수만 싣는다(43.5절).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_GUIDE } from '../../packages/core/src/mcp/tool-guide.ts';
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
  assert.deepEqual(s.groups, [{ id: g1, name: '1화', order: 1, suggested: false, instances: [p2], parent: null, path: '1화' }]);
  // 맨 위 그룹의 record 에는 parent 칸이 없다. 옛 작업의 그룹과 같은 모양이다(폴더 나무, rawdev 2026-12-17)
  assert.deepEqual(await storage.transaction(doc, async (tx) => (await engine.history.commonState(tx)).get(g1)!.content), { name: '1화', order: 1, suggested: false });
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
    assert.ok(listed.some((t) => t.name === 'add_instance'));
    // 도구 설명은 짧고 온전한 규칙은 read_tool_guide 의 도구 절에 있다(rawdev 2026-12-19)
    const group = TOOL_GUIDE.add_instance.split('\n').find((l) => l.startsWith('- group: ')) ?? '';
    assert.match(group, /Groups nest like folders, up to 5 levels\. Give an existing group id from groups of describe_document, or a path of group names such as 3D\/Episode 1\/cuts/);
    assert.match(group, /a new name makes a group suggested by you, which the person confirms/);
    assert.ok(GUIDE.includes('Only the person confirms new groups and moves screens to the archive work.'), GUIDE);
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

  // AI 키는 403 이다. AI 의 여러 화면 지우기(remove_instance)는 instance-remove.test.ts 가 본다
  assert.equal((await fetchApi(`/api/documents/${doc}/instance-active`, { requestId: rid(), base, instances: [p2], active: false }, aiKey)).status, 403);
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

// ---- 폴더 나무(instances-and-switching.md 8절 6번, rawdev 2026-12-17). 그룹 record 의 parent, 5단계, 같은 부모 안에서만 겹치지 않는 이름 ----
type Info = { id: string; name: string; parent: string | null; path: string; instances: string[]; suggested: boolean; order: number };
const groupList = async (doc: string) => (await screens(doc)).groups as Info[];
const pathsOf = async (doc: string) => (await groupList(doc)).map((g) => g.path);
const contentOf = (doc: string, id: string) => storage.transaction(doc, async (tx) => (await engine.history.commonState(tx)).get(id)?.content ?? null);

test('폴더 나무: 그룹 안에 그룹을 만들고, 이름은 같은 부모 안에서만 겹치지 않으며, 5단계를 넘는 것은 거절한다', async () => {
  const doc = await work('폴더');
  const add = async (name: string, parent?: string | null, extra: Record<string, unknown> = {}) => {
    const out = await groups(doc, { action: 'add', name, ...(parent === undefined ? {} : { parent }), ...extra });
    assert.equal(out.ok, true, JSON.stringify(out));
    return out.group as string;
  };
  const a = await add('3D');
  const b = await add('Episode 1', a);
  const c = await add('cuts', b);
  // 안에 만든 그룹의 record 는 parent 를 지니고, 원인에 그때의 경로가 남는다
  assert.deepEqual(await contentOf(doc, c), { name: 'cuts', order: 3, suggested: false, parent: b });
  const made = await groups(doc, { action: 'add', name: 'L4', parent: c });
  assert.equal(made.summary, `Group added: ${made.group} "L4" in group ${c} "3D/Episode 1/cuts"`);
  assert.deepEqual((await revisionOf(doc, made.revision)).rev.cause, { addGroup: { group: made.group, name: 'L4', instances: [], parent: c, path: '3D/Episode 1/cuts/L4' } });
  const d = made.group as string;
  const e = await add('L5', d);
  const list = await groupList(doc);
  assert.deepEqual(list.map((g) => [g.id, g.parent, g.path]), [[a, null, '3D'], [b, a, '3D/Episode 1'], [c, b, '3D/Episode 1/cuts'], [d, c, '3D/Episode 1/cuts/L4'], [e, d, '3D/Episode 1/cuts/L4/L5']]);

  // 6단계는 거절한다. 아무것도 바뀌지 않는다
  const before = await latestOf(doc);
  const deep = await groups(doc, { action: 'add', name: 'L6', parent: e });
  assert.deepEqual([deep.ok, deep.error, deep.reason, deep.details?.max], [false, 'INVALID_INPUT', 'group_too_deep', 5]);
  assert.equal(await latestOf(doc), before);
  // 없는 부모, 모양이 틀린 parent, 이름의 / 는 거절한다
  assert.equal((await groups(doc, { action: 'add', name: 'x', parent: 'g99' })).reason, 'group_unknown');
  assert.equal((await groups(doc, { action: 'add', name: 'x', parent: 5 })).error, 'INVALID_INPUT');
  const slash = await groups(doc, { action: 'add', name: 'a/b' });
  assert.deepEqual([slash.ok, slash.error], [false, 'INVALID_INPUT']);
  assert.match(slash.summary, /name cannot have \//);
  assert.equal((await groups(doc, { action: 'rename', group: a, name: '3D/2D' })).error, 'INVALID_INPUT');

  // 이름은 같은 부모 안에서만 겹치지 않으면 된다. 맨 위의 cuts 는 Episode 1 안의 cuts 와 겹치지 않는다
  const topCuts = await add('cuts');
  const twice = await groups(doc, { action: 'add', name: 'cuts', parent: b });
  assert.deepEqual([twice.reason, twice.details?.group], ['group_name_taken', c]);
  assert.match(twice.summary, /There is already a group named "cuts" in group .+ "3D\/Episode 1"/);
  assert.equal((await groups(doc, { action: 'rename', group: topCuts, name: '3D' })).reason, 'group_name_taken');
  const renamed = await groups(doc, { action: 'rename', group: topCuts, name: 'Episode 1' });
  assert.equal(renamed.ok, true, JSON.stringify(renamed));
  assert.equal((await groups(doc, { action: 'rename', group: c, name: 'L4' })).ok, true, '안쪽 이름 L4 와 겹치지 않는다(부모가 다르다)');
});

test('폴더 나무: 그룹을 다른 그룹 안이나 맨 위로 옮긴다. 자기 안으로는 가지 않고(group_cycle), 가장 깊은 자손까지 5단계를 넘으면 거절한다(group_too_deep)', async () => {
  const doc = await work('폴더 옮기기');
  const p2 = (await addInstance(doc, { package: 'aic.story', title: '컷' })).instance;
  const add = async (name: string, parent?: string) => (await groups(doc, { action: 'add', name, ...(parent ? { parent } : {}) })).group as string;
  // A > B > C > D, T, U 는 맨 위
  const a = await add('A');
  const b = await add('B', a);
  const c = await add('C', b);
  const d = await add('D', c);
  const t = await add('T');
  const u = await add('U');
  assert.equal((await groups(doc, { action: 'move', instances: [p2], group: d })).ok, true);

  // B(아래로 3단계 더)를 T 안으로: 1 + 3 = 4 단계. 화면 p2 는 D 에 그대로 있다
  const sinceMove = await latestOf(doc);
  const moved = await groups(doc, { action: 'move', group: b, parent: t });
  assert.equal(moved.ok, true, JSON.stringify(moved));
  assert.equal(moved.summary, `Group moved: ${b} "A/B" into group ${t} "T"`);
  const row = await revisionOf(doc, moved.revision);
  assert.deepEqual([row.rev.kind, row.rev.branch], ['instance', COMMON]);
  assert.deepEqual(row.rev.cause, { moveGroup: { group: b, name: 'B', from: a, parent: t, path: 'T/B' } });
  assert.deepEqual(await pathsOf(doc), ['A', 'T', 'T/B', 'T/B/C', 'T/B/C/D', 'U']);
  assert.equal(await groupOf(doc, p2), d);
  // 그 revision 은 사람의 것이고 바꾼 record 는 그룹뿐이다
  assert.equal(row.rev.participant, HUMAN_ID);
  assert.ok(row.changes.every((x) => x.type === 'group'), JSON.stringify(row.changes));

  // 자기 안이나 자기 아래로는 가지 않는다
  for (const parent of [b, c, d]) {
    const cycle = await groups(doc, { action: 'move', group: b, parent });
    assert.deepEqual([cycle.ok, cycle.error, cycle.reason], [false, 'INVALID_INPUT', 'group_cycle'], parent);
  }
  // 깊이: T/B/C/D 아래에 E 를 두면 5단계다. 그 B 를 U 안의 V(2단계) 안으로 옮기면 2 + 4 = 6 단계라 거절한다
  const e = await add('E', d);
  const v = await add('V', u);
  const latest = await latestOf(doc);
  const deep = await groups(doc, { action: 'move', group: b, parent: v });
  assert.deepEqual([deep.ok, deep.reason], [false, 'group_too_deep']);
  assert.equal(await latestOf(doc), latest);
  // U(맨 위, 1단계)로는 된다: 1 + 4 = 5
  assert.equal((await groups(doc, { action: 'move', group: b, parent: u })).ok, true);
  assert.deepEqual(await pathsOf(doc), ['A', 'T', 'U', 'U/V', 'U/B', 'U/B/C', 'U/B/C/D', 'U/B/C/D/E']);
  assert.equal((await groups(doc, { action: 'add', name: 'F', parent: e })).reason, 'group_too_deep');

  // 맨 위로. 같은 이름이 맨 위에 있으면 거절한다
  await add('C');
  const clash = await groups(doc, { action: 'move', group: c, parent: null });
  assert.deepEqual([clash.ok, clash.reason], [false, 'group_name_taken']);
  const up = await groups(doc, { action: 'move', group: v, parent: null });
  assert.equal(up.ok, true, JSON.stringify(up));
  assert.equal(up.summary, `Group moved: ${v} "U/V" to the top level`);
  assert.deepEqual((await revisionOf(doc, up.revision)).rev.cause, { moveGroup: { group: v, name: 'V', from: u, parent: null } });
  // 맨 위 그룹의 record 에서는 parent 칸이 빠진다
  assert.equal(Object.hasOwn((await contentOf(doc, v)) as object, 'parent'), false);
  // 이미 그곳이면 바꿀 것이 없다
  assert.equal((await groups(doc, { action: 'move', group: v, parent: null })).error, 'INVALID_INPUT');

  // before: 같은 부모 안의 차례. V 를 A 앞으로
  const order = await groups(doc, { action: 'move', group: v, parent: null, before: a });
  assert.equal(order.ok, true, JSON.stringify(order));
  assert.equal(order.summary, `Group moved: ${v} "V" within the top level, before ${a} "A"`);
  assert.deepEqual((await groupList(doc)).filter((g) => g.parent === null).map((g) => g.name), ['V', 'A', 'T', 'U', 'C']);
  // before 는 새 부모 안의 그룹이어야 한다
  assert.equal((await groups(doc, { action: 'move', group: v, parent: u, before: a })).error, 'INVALID_INPUT');
  // 다른 부모의 그룹 앞으로 옮기기: 부모와 차례를 한 revision 에 바꾼다
  const into = await groups(doc, { action: 'move', group: t, parent: u, before: b });
  assert.equal(into.ok, true, JSON.stringify(into));
  assert.deepEqual((await groupList(doc)).filter((g) => g.parent === u).map((g) => g.name), ['T', 'B']);
  // 사람의 화면이 읽는 변경 요약(about): path 는 옮긴 뒤의 경로이고, 같은 부모 안에서 차례만 바꾼 것은 within 이다
  const moves = (await api(`/api/documents/${doc}/changes?since=${encodeURIComponent(sinceMove)}`)).newChanges
    .map((x: { about?: { kind: string } }) => x.about)
    .filter((x: { kind: string } | undefined) => x?.kind === 'moveGroup');
  assert.deepEqual(moves, [
    { kind: 'moveGroup', group: b, name: 'B', parent: t, path: 'T/B' },
    { kind: 'moveGroup', group: b, name: 'B', parent: u, path: 'U/B' },
    { kind: 'moveGroup', group: v, name: 'V', parent: null },
    { kind: 'moveGroup', group: v, name: 'V', parent: null, within: true },
    { kind: 'moveGroup', group: t, name: 'T', parent: u, path: 'U/T' },
  ]);

  // 모양: 그룹을 옮기면 parent 가 있어야 하고, 화면을 옮길 때는 parent 와 before 를 쓰지 않는다
  assert.equal((await groups(doc, { action: 'move', group: v })).error, 'INVALID_INPUT');
  assert.equal((await groups(doc, { action: 'move', instances: [p2], group: v, parent: null })).error, 'INVALID_INPUT');
  assert.equal((await groups(doc, { action: 'move', group: v, parent: 'g999' })).reason, 'group_unknown');
});

test('폴더 나무: 그룹을 지우면 그 화면과 안쪽 그룹은 한 단계 위로 가고 화면은 지워지지 않는다. 올라갈 이름이 겹치면 지우지 않는다', async () => {
  const doc = await work('폴더 지우기');
  const p2 = (await addInstance(doc, { package: 'aic.story', title: '둘' })).instance;
  const p3 = (await addInstance(doc, { package: 'aic.story', title: '셋' })).instance;
  const add = async (name: string, parent?: string) => (await groups(doc, { action: 'add', name, ...(parent ? { parent } : {}) })).group as string;
  // 3D > Episode 1 > cuts(p3) > L4, Episode 1 에는 p2
  const a = await add('3D');
  const b = await add('Episode 1', a);
  const c = await add('cuts', b);
  const d = await add('L4', c);
  await groups(doc, { action: 'move', instances: [p2], group: b });
  await groups(doc, { action: 'move', instances: [p3], group: c });

  // Episode 1 안에 L4 라는 그룹이 있으면 cuts 의 L4 가 올라갈 곳에서 겹치므로 cuts 를 지우지 않는다
  const extra = await add('L4', b);
  const latest = await latestOf(doc);
  const clash = await groups(doc, { action: 'remove', group: c });
  assert.deepEqual([clash.ok, clash.reason, clash.details?.group], [false, 'group_name_taken', extra]);
  assert.equal(await latestOf(doc), latest);
  await groups(doc, { action: 'remove', group: extra });

  // cuts 를 지운다: L4 와 p3 은 Episode 1 로 간다
  const removed = await groups(doc, { action: 'remove', group: c });
  assert.equal(removed.ok, true, JSON.stringify(removed));
  assert.equal(removed.summary, `Group removed: ${c} "3D/Episode 1/cuts". Its screens ${p3} are now in group ${b} "3D/Episode 1". Its groups ${d} are now in group ${b} "3D/Episode 1"`);
  assert.deepEqual((await revisionOf(doc, removed.revision)).rev.cause, { removeGroup: { group: c, name: 'cuts', instances: [p3], groups: [d], parent: b } });
  assert.deepEqual(await pathsOf(doc), ['3D', '3D/Episode 1', '3D/Episode 1/L4']);
  assert.deepEqual([await groupOf(doc, p2), await groupOf(doc, p3)], [b, b]);
  // 맨 위 그룹을 지우면 안쪽 그룹은 맨 위로, 화면은 그룹 밖으로 간다. 화면은 지워지지 않는다
  const top = await groups(doc, { action: 'remove', group: a });
  assert.equal(top.ok, true, JSON.stringify(top));
  assert.equal(top.summary, `Group removed: ${a} "3D". Its groups ${b} are now at the top level`);
  assert.deepEqual(await pathsOf(doc), ['Episode 1', 'Episode 1/L4']);
  assert.equal(Object.hasOwn((await contentOf(doc, b)) as object, 'parent'), false);
  const s = await screens(doc);
  assert.deepEqual(s.instances.map((i: { id: string; active: boolean; group: string | null }) => [i.id, i.active, i.group]), [['p1', true, null], [p2, true, b], [p3, true, b]]);
});

test('폴더 나무: AI 의 add_instance { group } 은 경로를 받는다. 있는 그룹은 쓰고 없는 그룹은 제안 그룹으로 만든다. describe_document 는 화면을 경로로 적는다', async () => {
  const doc = await work('AI 의 경로');
  const top = (await groups(doc, { action: 'add', name: '3D' })).group as string;
  const client = await connect();
  try {
    const add = async (args: Record<string, unknown>) => call(client, 'add_instance', { document: doc, request_id: rid(), base_revision: await latestOf(doc), package: 'aic.story', ...args });
    // 3D 는 있고 Episode 1 과 cuts 는 새로 만든다. 그룹 record 둘과 인스턴스가 한 revision 이다
    const since = await latestOf(doc);
    const first = await add({ title: '컷 1', group: ' 3D / Episode 1 / cuts ' });
    assert.equal(first.ok, true, JSON.stringify(first));
    const list = await groupList(doc);
    const ep = list.find((g) => g.path === '3D/Episode 1')!;
    const cuts = list.find((g) => g.path === '3D/Episode 1/cuts')!;
    assert.deepEqual([ep.parent, ep.suggested, cuts.parent, cuts.suggested, cuts.instances], [top, true, ep.id, true, [first.instance]]);
    assert.equal(list.find((g) => g.id === top)!.suggested, false);
    assert.ok(first.summary.endsWith(`. Suggested new groups ${ep.id}, ${cuts.id} for "3D/Episode 1/cuts". The person confirms each of them`), first.summary);
    const row = await revisionOf(doc, first.revision);
    assert.deepEqual(row.changes.slice(0, 3).map((c) => [c.record, c.type]), [[ep.id, 'group'], [cuts.id, 'group'], [first.instance, 'instance']]);
    assert.deepEqual((row.rev.cause as { addInstance: object }).addInstance, { instance: first.instance, package: 'aic.story', title: '컷 1', group: cuts.id, suggestedGroup: true, suggestedGroups: [ep.id, cuts.id], path: '3D/Episode 1/cuts' });
    // 사람의 화면이 읽는 변경 요약(about)에 경로가 있다
    const changes = await api(`/api/documents/${doc}/changes?since=${encodeURIComponent(since)}`);
    const about = changes.newChanges.find((x: { revision: string }) => x.revision === first.revision)?.about;
    assert.deepEqual([about?.kind, about?.group, about?.groupPath, about?.suggestedGroup], ['addInstance', cuts.id, '3D/Episode 1/cuts', true]);

    // 같은 경로는 있는 그룹을 쓴다. id 로도 어느 단계든 가리킨다
    const second = await add({ title: '컷 2', group: '3D/Episode 1/cuts' });
    assert.ok(second.summary.endsWith(` in group ${cuts.id} "3D/Episode 1/cuts"`), second.summary);
    const third = await add({ title: '컷 3', group: cuts.id });
    assert.equal(await groupOf(doc, third.instance), cuts.id);
    // / 가 없는 이름은 맨 위 그룹만 찾는다. 안쪽의 cuts 를 쓰지 않고 맨 위에 새 제안 그룹을 만든다
    const plain = await add({ title: '맨 위', group: 'cuts' });
    const plainGroup = await groupOf(doc, plain.instance);
    assert.ok(plainGroup && plainGroup !== cuts.id);
    assert.deepEqual((await groupList(doc)).find((g) => g.id === plainGroup)!.parent, null);
    assert.ok(plain.summary.endsWith(`. Suggested a new group ${plainGroup} "cuts" for it. The person confirms it`), plain.summary);

    // 모양: 6칸, 빈 칸, 그룹 id 처럼 보이는 새 칸은 거절하고 아무것도 바꾸지 않는다
    const latest = await latestOf(doc);
    const six = await add({ group: 'a/b/c/d/e/f' });
    assert.deepEqual([six.ok, six.error, six.reason], [false, 'INVALID_INPUT', 'group_too_deep']);
    assert.equal((await add({ group: '3D//cuts' })).error, 'INVALID_INPUT');
    assert.equal((await add({ group: '3D/g99' })).reason, 'group_unknown');
    // 있는 4단계 그룹 아래에 두 칸을 더하면 6단계라 거절한다(경로의 칸 수가 단계다)
    assert.equal((await add({ group: '3D/Episode 1/cuts/L4/L5/L6' })).reason, 'group_too_deep');
    assert.equal(await latestOf(doc), latest);
    const five = await add({ title: '깊은 컷', group: '3D/Episode 1/cuts/L4/L5' });
    assert.equal(five.ok, true, JSON.stringify(five));

    // describe_document: 화면은 경로로 적고, 화면 없이 안쪽 그룹만 든 그룹(3D, 3D/Episode 1, 3D/Episode 1/cuts/L4)은 줄이 없다
    const described = await call(client, 'describe_document', { document: doc });
    const text = described.screensText as string;
    assert.ok(text.includes(`- Group ${cuts.id} "3D/Episode 1/cuts" (suggested by the AI, the person has not confirmed it): ${first.instance} 컷 1 (aic.story), ${second.instance} 컷 2 (aic.story), ${third.instance} 컷 3 (aic.story)`), text);
    assert.ok(text.includes(`"3D/Episode 1/cuts/L4/L5" (suggested by the AI, the person has not confirmed it): ${five.instance} 깊은 컷 (aic.story)`), text);
    assert.ok(!text.includes(`- Group ${top} `) && !text.includes(`- Group ${ep.id} `), text);
    // AI 에게 가는 groups: 맨 위 그룹은 옛 모양 그대로이고(parent, path 없음) 안쪽 그룹만 parent 와 path 가 있다
    const shown = described.groups as Array<Record<string, unknown>>;
    assert.deepEqual(Object.keys(shown.find((g) => g.id === top)!).sort(), ['id', 'instances', 'name', 'order', 'suggested']);
    assert.deepEqual([shown.find((g) => g.id === cuts.id)!.parent, shown.find((g) => g.id === cuts.id)!.path], [ep.id, '3D/Episode 1/cuts']);

    // 사람은 제안 그룹을 하나씩 확정하거나 푼다. cuts 만 확정하고 Episode 1 은 푼다: cuts 는 3D 안으로 올라가고 화면은 그대로다
    assert.equal((await groups(doc, { action: 'confirm', group: cuts.id })).ok, true);
    assert.equal((await groupList(doc)).find((g) => g.id === ep.id)!.suggested, true);
    const undone = await groups(doc, { action: 'remove', group: ep.id });
    assert.equal(undone.ok, true, JSON.stringify(undone));
    const after = await groupList(doc);
    assert.deepEqual([after.find((g) => g.id === cuts.id)!.path, after.find((g) => g.id === cuts.id)!.suggested], ['3D/cuts', false]);
    assert.equal(await groupOf(doc, first.instance), cuts.id);
  } finally {
    await client.close();
  }
});
