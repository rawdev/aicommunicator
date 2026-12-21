// 사람의 화면 더하기(rawdev 2026-12-19)의 끝에서 끝까지. 사람은 실제 호스트 API(GET, POST instance-add)로 설치한 플러그인의 빈 화면을 더하고,
// AI 는 MCP 의 add_instance 로만 더한다(호스트 API 는 AI 키를 403 으로 막는다). 사람의 더하기는 AI 의 add_instance 와 같은 엔진 길이라 kind
// instance 인 공통 revision 하나이고 참여자가 사람이다. 넣을 그룹은 있는 그룹의 id 만 받는다. AI 나 다른 사람이 커서를 쥐었으면 다른 사람의
// 쓰기처럼 거절하고, 빈 커서는 쥐지 않는다. AI 는 read_changes 에서 더한 화면과 그 사용법을 읽는 방법을 본다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, COMMON, Engine, HUMAN_ID, openStorage, type InstanceContent, type LoadedPlugin, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { runner, story } from '../conformance/helpers.ts';
import { contentFixture } from '../fixtures/content-fixture.ts';

process.env.AIC_NO_BROWSER = '1';

// 이 컴퓨터의 운영체제에서 돌지 않는 플러그인. 코어는 막지 않지만 [화면 추가] 의 목록에는 없다(034 2.1절)
const elsewhere: LoadedPlugin = {
  ...contentFixture,
  manifest: { ...contentFixture.manifest, id: 'aic.fixture-elsewhere', title: '다른 운영체제', requires: { os: [process.platform === 'win32' ? 'linux' : 'windows'] } },
} as LoadedPlugin;

let storage: Storage;
let server: CoreServer;
let engine: Engine;
let aiKey: string;
let humanKey: string;
let dataDir: string;
let n = 0;
const rid = () => `ia-${(n += 1)}`;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-instance-add-'));
  storage = await openStorage(`sqlite:${path.join(dataDir, 'aic.sqlite')}`);
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([story, contentFixture, elsewhere].map((p) => [p.manifest.id, p]));
  engine = new Engine(storage, runner, plugins);
  // 켠 코어처럼 커서로 쓰기를 막는다
  engine.cursorOn = true;
  server = await startCoreServer({ engine, auth, plugins, port: 0 });
});

after(async () => {
  await server.close();
  await storage.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const fetchApi = (p: string, body?: unknown, key = humanKey) =>
  fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const api = async (p: string, body?: unknown, key = humanKey) => (await fetchApi(p, body, key)).json();
const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;
/** 사람이 [화면 추가] 에서 고른다. 기준은 지금 마지막 revision 이다. */
const addScreen = async (doc: string, body: Record<string, unknown>) => api(`/api/documents/${doc}/instance-add`, { requestId: rid(), base: await latestOf(doc), ...body });
const screens = async (doc: string) => api(`/api/documents/${doc}/instances`);
async function work(title: string): Promise<string> {
  const made = await api('/api/documents', { title, plugin: 'aic.story' });
  assert.ok(made.documentId, JSON.stringify(made));
  return made.documentId as string;
}
async function connect() {
  const client = new Client({ name: 'instance-add', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  return client;
}
const callText = async (c: Client, tool: string, args: Record<string, unknown>) => ((await c.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
const call = async (c: Client, tool: string, args: Record<string, unknown>) => JSON.parse(await callText(c, tool, args));

test('사람이 설치한 플러그인의 빈 화면을 더한다: 사람의 변경인 공통 revision 하나이고, 지금 고치는 화면의 그룹에 넣으며, AI 키는 403 이다', async () => {
  const doc = await work('화면 더하기');

  // 고를 수 있는 플러그인. 이 컴퓨터의 운영체제에서 돌지 않는 것은 없고 이름 차례다. AI 키는 목록도 읽지 못한다
  const listed = await api(`/api/documents/${doc}/instance-add`);
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.deepEqual(
    listed.plugins.map((p: { package: string }) => p.package).sort(),
    [story.manifest.id, contentFixture.manifest.id].sort(),
  );
  assert.ok(listed.plugins.every((p: { title: string }) => typeof p.title === 'string' && p.title !== ''));
  assert.equal((await fetchApi(`/api/documents/${doc}/instance-add`, undefined, aiKey)).status, 403);
  const base = await latestOf(doc);
  const byAi = await fetchApi(`/api/documents/${doc}/instance-add`, { requestId: rid(), base, package: 'aic.fixture-content' }, aiKey);
  assert.equal(byAi.status, 403);
  assert.equal((await byAi.json()).error, 'The person adds screens here. The AI uses the add_instance tool');
  // 엔진도 참여자가 사람인지 다시 본다
  const engineAi = await engine.addInstance({ documentId: doc, participant: AI_ID, tool: { name: 'test-ai' } }, { requestId: rid(), base, package: 'aic.fixture-content' }, { byPerson: true });
  assert.deepEqual([engineAi.ok, !engineAi.ok && engineAi.reason], [false, 'person_only']);
  assert.equal(await latestOf(doc), base, '거절은 아무것도 바꾸지 않았다');

  // 지금 고치는 화면(p1)을 그룹에 넣고, 사람이 쪽지 화면을 그 그룹에 더한다
  const g = await api(`/api/documents/${doc}/groups`, { requestId: rid(), base, action: 'add', name: '1화', instances: ['p1'] });
  assert.equal(g.ok, true, JSON.stringify(g));
  const before = await latestOf(doc);
  const added = await addScreen(doc, { package: 'aic.fixture-content', title: '쪽지', group: g.group });
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(added.instance, 'p2');
  const row = await storage.transaction(doc, async (tx) => ({ rev: (await tx.revision(added.revision))!, changes: await tx.changesOf(added.revision) }));
  assert.deepEqual([row.rev.kind, row.rev.branch, row.rev.participant], ['instance', COMMON, HUMAN_ID]);
  assert.deepEqual(row.rev.cause, { addInstance: { instance: 'p2', package: 'aic.fixture-content', title: '쪽지', group: g.group } });
  const content = row.changes.find((c) => c.record === 'p2')!.after as InstanceContent;
  assert.deepEqual([content.package, content.title, content.group, content.active], ['aic.fixture-content', '쪽지', g.group, true]);
  // 플러그인의 처음 record 도 같은 revision 에 있다(AI 의 add_instance 와 같다)
  assert.ok(row.changes.some((c) => c.owner === 'p2'), JSON.stringify(row.changes));

  // 화면 목록에 나오고, 옮기지 않으므로 지금 고치는 화면은 그대로다. 화면이 읽는 변경 목록에는 사람이 더했다고 나온다
  const s = await screens(doc);
  assert.deepEqual(s.instances.map((i: { id: string; group: string | null; active: boolean }) => [i.id, i.group, i.active]), [['p1', g.group, true], ['p2', g.group, true]]);
  assert.equal(s.editing.id, 'p1');
  const changes = (await api(`/api/documents/${doc}/changes?since=${before}`)).newChanges as Array<{ revision: string; participant: string; about?: unknown }>;
  const mine = changes.find((c) => c.revision === added.revision)!;
  assert.deepEqual([mine.participant, mine.about], [HUMAN_ID, { kind: 'addInstance', instance: 'p2', package: 'aic.fixture-content', title: '쪽지', group: g.group, groupName: null }]);
  // 빈 커서는 쥐지 않는다. AI 가 새 화면을 바로 채울 수 있게 하려는 것이다
  assert.equal(s.cursor.holder, null);

  // 같은 requestId 는 앞의 답을 돌려주고 다시 더하지 않는다
  const replayBody = { requestId: 'ia-replay', base: await latestOf(doc), package: 'aic.story' };
  const first = await api(`/api/documents/${doc}/instance-add`, replayBody);
  const again = await api(`/api/documents/${doc}/instance-add`, replayBody);
  assert.deepEqual([first.ok, again.revision, again.instance], [true, first.revision, first.instance]);
  // 그룹을 주지 않으면 그룹 밖이고, 이름을 주지 않으면 플러그인 이름이다
  assert.equal((await screens(doc)).instances.find((i: { id: string }) => i.id === first.instance).group, null);
});

test('사람의 화면 더하기가 거절하는 것: 없는 플러그인, 외부 연결(aic.link), 그룹 이름이나 없는 그룹, 빈 package. 거절은 아무것도 바꾸지 않는다', async () => {
  const doc = await work('거절');
  const refused = async (body: Record<string, unknown>, error: string, reason?: string) => {
    const before = await latestOf(doc);
    const r = await addScreen(doc, body);
    assert.deepEqual([r.ok, r.error], [false, error], JSON.stringify(r));
    if (reason) assert.equal(r.reason, reason, JSON.stringify(r));
    assert.equal(await latestOf(doc), before, '거절은 아무것도 바꾸지 않았다');
    return r;
  };
  await refused({ package: 'aic.not-installed' }, 'TARGET_NOT_FOUND');
  await refused({ package: 'aic.link' }, 'INVALID_INPUT');
  await refused({}, 'INVALID_INPUT');
  await refused({ package: 'aic.story', group: '새 그룹' }, 'INVALID_INPUT');
  await refused({ package: 'aic.story', group: 'g99' }, 'TARGET_NOT_FOUND', 'group_unknown');
  await refused({ package: 'aic.story', title: 'x'.repeat(81) }, 'INVALID_INPUT');
  // 운영체제는 코어가 막지 않는다(034 2.1절). 목록에서만 뺀다
  const other = await addScreen(doc, { package: 'aic.fixture-elsewhere' });
  assert.equal(other.ok, true, JSON.stringify(other));
});

test('AI 가 커서를 쥔 동안에는 다른 사람의 쓰기처럼 cursor_with_ai 로 거절하고 요청을 접수한다. AI 가 done 으로 돌려준 뒤 더한 화면은 AI 가 read_changes 에서 사용법을 읽는 방법과 함께 본다', async () => {
  const doc = await work('커서');
  const client = await connect();
  try {
    // AI 가 개념을 고쳐 커서를 쥔다
    const wrote = await call(client, 'apply_operation', { document: doc, request_id: rid(), base_revision: await latestOf(doc), steps: [{ op: 'node.add', input: { name: '철수' } }] });
    assert.equal(wrote.ok, true, JSON.stringify(wrote));
    assert.equal((await screens(doc)).cursor.holder, 'ai');
    const before = await latestOf(doc);
    const r = await addScreen(doc, { package: 'aic.fixture-content' });
    assert.deepEqual([r.ok, r.error, r.reason], [false, 'INVALID_STATE', 'cursor_with_ai'], JSON.stringify(r));
    assert.equal(r.cursorRequest.participant, HUMAN_ID, '쥔 AI 대화에 요청을 접수한다');
    assert.equal(await latestOf(doc), before);

    // AI 가 done 으로 돌려준 뒤에는 더한다. 커서는 빈 상태 그대로다
    await callText(client, 'read_changes', { document: doc, done: true });
    const since = await latestOf(doc);
    const added = await addScreen(doc, { package: 'aic.fixture-content', title: '사람의 쪽지' });
    assert.equal(added.ok, true, JSON.stringify(added));
    assert.equal((await screens(doc)).cursor.holder, null);

    // AI 는 read_changes 에서 사람이 더한 화면과 그 사용법을 읽는 방법을 본다
    const text = await callText(client, 'read_changes', { document: doc, since });
    const line = text.split('\n').find((l) => l.startsWith(`- ${added.revision} `));
    assert.ok(line, text);
    assert.match(line!, new RegExp(`Instance added: ${added.instance} 사람의 쪽지 \\(aic\\.fixture-content `));
    assert.ok(line!.endsWith(`Read how to use the new screen ${added.instance} with describe_document guides: ["aic.fixture-content"]`), line);
    // 그 방법대로 읽으면 쪽지 화면의 사용법이 온다
    const forms = await call(client, 'describe_document', { document: doc, guides: ['aic.fixture-content'] });
    assert.deepEqual(forms.guides.map((g: { package: string }) => g.package), ['aic.fixture-content']);
    assert.equal(typeof forms.guides[0].aiGuide, 'string');

    // AI 가 스스로 더한 화면에는 그 말을 붙이지 않는다. add_instance 의 답에 aiGuide 가 이미 있다
    const mineSince = await latestOf(doc);
    const own = await call(client, 'add_instance', { document: doc, request_id: rid(), base_revision: mineSince, package: 'aic.story', title: 'AI 의 화면' });
    assert.equal(own.ok, true, JSON.stringify(own));
    assert.equal(typeof own.aiGuide, 'string');
    const ownText = await callText(client, 'read_changes', { document: doc, since: mineSince });
    const ownLine = ownText.split('\n').find((l) => l.startsWith(`- ${own.revision} `))!;
    assert.ok(ownLine && !ownLine.includes('describe_document guides'), ownText);
  } finally {
    await client.close();
  }
});
