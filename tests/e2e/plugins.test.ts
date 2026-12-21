// MCP 로 본 032 18절 1번과 2번, 034 3절에서 5절, 037 3절과 4절. 시험용 AI 클라이언트가 안내문, describe_document, list_plugins,
// 작업 만들기, read_concept, begin_generation 을 부른다. 플러그인은 스토리, 소개가 없는 쪽지, 소개와 예 셋과 바깥 도구가 있는 쪽지다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_GUIDE } from '../../packages/core/src/mcp/tool-guide.ts';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, currentOs, Engine, firstSentence, HUMAN_ID, makePlugin, openStorage, OS_NOTE, type LoadedPlugin, type Manifest, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { GUIDE, PLUGINS_LINE } from '../../packages/core/src/mcp/mcp.ts';
import { NOTES } from '../../packages/core/src/mcp/notes.ts';
import { runner, story } from '../conformance/helpers.ts';
import { fixture } from '../fixtures/fixture-plugin.ts';
import { choose } from './start-helper.ts';

const otherOs = currentOs() === 'linux' ? 'macos' : 'linux';
const about: LoadedPlugin = makePlugin(
  {
    ...fixture.manifest,
    id: 'aic.about',
    title: '소개 쪽지',
    about: '쪽지를 적어 두고 다시 읽는 화면이다. 쪽지마다 적은 날이 붙고, 지난 쪽지를 찾아 읽을 수 있다.',
    examples: [
      { ask: '첫째 일', does: '첫째 방법' },
      { ask: '둘째 일', does: '둘째 방법' },
      { ask: '셋째 일', does: '셋째 방법' },
    ],
    requires: { os: [otherOs], external: [{ name: 'Figma', kind: 'web', account: 'free', install: false, note: '그림을 그린다' }, { name: 'Blender', kind: 'program', account: 'none', install: true }] },
  } as Manifest,
  fixture.code,
);

let storage: Storage;
let server: CoreServer;
let aiKey: string;
let humanKey: string;
const plugins = new Map([story, fixture, about].map((p) => [p.manifest.id, p]));

before(async () => {
  storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  server = await startCoreServer({ engine: new Engine(storage, runner, plugins), auth, plugins, port: 0 });
});

after(async () => {
  await server.close();
  await storage.close();
});

async function connect() {
  const client = new Client({ name: 'test-ai', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  return client;
}
const callText = async (c: Client, tool: string, args: Record<string, unknown>) => ((await c.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
const call = async (c: Client, tool: string, args: Record<string, unknown>) => JSON.parse(await callText(c, tool, args));
const api = (p: string, init: RequestInit = {}) => fetch(`${server.url}${p}`, { ...init, headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json', ...init.headers } }).then((r) => r.json());

test('안내문: GUIDE 의 권하기 규칙 뒤에는 list_plugins 로 읽으라는 한 줄뿐이다. 플러그인의 요약본과 화면 사용법은 싣지 않는다(037 3절)', async () => {
  const ai = await connect();
  const guide = ai.getInstructions()!;
  assert.ok(guide.startsWith(GUIDE));
  assert.equal(guide, `${GUIDE}\n\n${PLUGINS_LINE}`, '플러그인 수와 상관없이 GUIDE 와 한 줄이다');
  assert.equal(PLUGINS_LINE, 'Read the available plugins with list_plugins when you create a new work and when another screen seems needed.');
  // 플러그인의 쓰는 법, 소개, 예, 실행 환경은 안내문에 없다
  for (const p of [story, fixture, about]) {
    const aiGuide = (runner.call(p, 'describe', []) as { aiGuide: string }).aiGuide;
    if (aiGuide) assert.ok(!guide.includes(aiGuide), `${p.manifest.id} 의 aiGuide 가 안내문에 없다`);
  }
  assert.doesNotMatch(guide, /쪽지를 적어 두고 다시 읽는 화면이다|첫째 일|바깥 도구 Figma|실행 환경:/);
  // 특별한 플러그인이 없으므로 코어 안내는 스토리를 전제하지 않는다. 작업이 없을 때의 시작과, 내 변경이 공통에 드는 때를 적는다.
  assert.ok(!GUIDE.includes('작품'));
  assert.doesNotMatch(GUIDE, /\bnovel/i);
  // 작업을 시작할 때 read_changes 와 read_concept, 처음 열 때 describe_document 를 한 번 부른다(037 4절)
  assert.match(GUIDE, /When you start in a work, call read_changes, then read_concept for the base revision\. When you first open a work \(also one you just created\), call describe_document once;/);
  // 시작할 때(032 25절, 037 3절): 안내문에는 start_work 와 list_documents 를 부르고 그 답의 안내를 따르라는 것만 있다. 처음 온 사람의 소개와 샘플,
  // 다시 온 사람의 환영은 list_documents 의 안내(notes.ts)로 옮겼다(draft_guide_split.md 2.3절 When you start)
  const start = GUIDE.slice(GUIDE.indexOf('When you start\n'), GUIDE.indexOf('\n\nSecurity'));
  assert.ok(GUIDE.indexOf('When you start\n') > 0 && start.length > 0, '시작할 때 단락이 보안과 작업 순서 앞에 있다');
  for (const must of [
    // 사람이 AIC 로 일하자고 하면 화면을 여는 start_work 가 먼저다(032 35.1절 3번)
    'call start_work first, then list_documents, and follow the notes in their answers',
    'Do not call start_work in a conversation where the person has not mentioned AIC',
  ]) {
    assert.ok(start.includes(must), must);
  }
  for (const moved of ['AIC is a tool where a person and an AI design a work together', 'lastChange', 'switchPending', 'try a sample']) assert.ok(!GUIDE.includes(moved), moved);
  for (const must of ['AIC is a tool where a person and an AI design a work together while looking at the same screen', 'whether they want to try a sample', 'read list_plugins, say in one or two sentences which plugin fits and which combination works well with it, let the person choose, then call create_document']) {
    assert.ok(NOTES.firstUse.includes(must), must);
  }
  for (const must of ['lastChange', 'switchPending', 'If they ask for a new work, do not introduce AIC']) assert.ok(NOTES.welcome.includes(must), must);
  // 권하기: 다른 화면이 더 맞으면 권하고, 사람이 동의한 뒤에만 더한다. 맞는 것이 없거나 사람이 설치를 부탁하면 등록 사이트를 찾고 그 답의 안내를 따른다
  assert.match(GUIDE, /If another plugin's screen fits the task better, suggest it and say what it needs; add it with add_instance only after the person agrees\. If no plugin here fits, or the person asks you to install one, search with search_registry and follow its note\./);
  assert.doesNotMatch(GUIDE, /availablePlugins|"쓸 수 있는 플러그인" 목록|"available plugins" list/);

  const tools = (await ai.listTools()).tools;
  // 도구 설명은 짧고 온전한 규칙은 read_tool_guide 의 도구 절에 있다(rawdev 2026-12-19)
  const said = (tool: string) => (tools.some((t) => t.name === tool) ? TOOL_GUIDE[tool] : '');
  assert.match(tools.find((t) => t.name === 'create_document')!.description!, /First suggest a fitting plugin from list_plugins and let the person choose\./);
  // 같은 말을 하는 도구 설명(draft_guide_split.md 2.3절 Recommending other plugins, Work order)
  assert.match(said('create_document'), /Before calling it, read list_plugins, say in one or two sentences which plugin fits what the person wants to do \(and which combination works well with it\), and let the person choose; do not recommend a plugin that is not in list_plugins\./);
  assert.match(said('read_plugin_manual'), /When the person asks how to use a plugin, read it with this, answer with a summary, and tell them to open \[Manual\] in the plugin window on the screen for details\./);
  assert.match(said('list_plugins'), /When you suggest a plugin, say which operating system and outside tools it needs \(and whether installation or sign-up is needed\); do not suggest one whose tool the person said they do not use\./);
  assert.match(said('read_changes'), /Do not repeat changes left by an earlier session as new requests\./);
  const prop = (tool: string, name: string) => ({ description: said(tool).split('\n').find((l) => l.startsWith(`- ${name}: `)) });
  assert.match(prop('add_instance', 'package').description!, /Choose it from list_plugins/);
  assert.match(prop('create_document', 'plugin').description!, /Choose it from list_plugins/);
  assert.match(prop('create_document', 'plugin').description!, /With two or more, the request is rejected with INVALID_INPUT/);
  await ai.close();
});

test('작업 만들기: 플러그인이 셋이면 고르지 않은 요청은 INVALID_INPUT 과 availablePlugins. MCP 와 호스트 API 가 같다', async () => {
  const ai = await connect();
  // 고를 수 없는 플러그인은 시작할 작업을 열기 전에 거절한다
  const refused = await call(ai, 'create_document', { title: '고르지 않음' });
  assert.equal(refused.ok, false);
  assert.equal(refused.error, 'INVALID_INPUT');
  assert.deepEqual(
    refused.details.availablePlugins.map((p: { package: string }) => p.package),
    ['aic.about', 'aic.fixture', 'aic.story'],
  );
  const host = await api('/api/documents', { method: 'POST', body: JSON.stringify({ title: '화면에서 고르지 않음' }) });
  assert.equal(host.ok, false);
  assert.equal(host.error, 'INVALID_INPUT');
  assert.equal(host.details.availablePlugins.length, 3);
  const bad = await api('/api/documents', { method: 'POST', body: JSON.stringify({ title: '틀린 플러그인', plugin: 3 }) });
  assert.equal(bad.error, 'INVALID_INPUT');
  const hostMade = await api('/api/documents', { method: 'POST', body: JSON.stringify({ title: '화면에서 고름', plugin: 'aic.fixture' }) });
  assert.ok(hostMade.documentId, JSON.stringify(hostMade));
  // AI 에게 가는 describe_document 는 맨 위의 id 를 싣지 않는다(2026-12-10). 편집 화면의 패키지는 instances 에 있다
  const described = await call(ai, 'describe_document', { document: hostMade.documentId });
  assert.equal(described.instances.find((i: { id: string }) => i.id === described.editing.id).package, 'aic.fixture');
  await ai.close();
});

test('list_plugins 에 작업을 주면 전체의 짧은 모양(소개의 첫 문장, 예의 부탁, 실행 환경, 운영체제 알림)과 이미 있는 인스턴스 id. plugins 로 고르면 소개와 예 전부. describe_document 는 설치된 전체를 싣지 않고 이 작업의 화면 사용법만 싣는다(037 2절, 4절)', async () => {
  const ai = await connect();
  const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '목록', plugin: 'aic.story' }));
  const doc = made.documentId;
  const list = async () => (await call(ai, 'list_plugins', { document: doc })) as { plugins: Array<Record<string, any>> };
  const pick = (d: { plugins: Array<Record<string, any>> }, pkg: string) => d.plugins.find((p) => p.package === pkg)!;
  const first = await list();
  // 늘 짧은 모양이다(rawdev 2026-12-10). 소개의 첫 문장(purpose), 예의 부탁만(asks), 실행 환경과 운영체제 알림, 이미 있는 인스턴스 id
  assert.deepEqual(pick(first, 'aic.about'), {
    package: 'aic.about',
    title: '소개 쪽지',
    purpose: firstSentence(about.manifest.about!),
    asks: ['첫째 일', '둘째 일', '셋째 일'],
    requires: about.manifest.requires,
    osNote: OS_NOTE,
    instances: [],
  });
  assert.equal(pick(first, 'aic.about').purpose, '쪽지를 적어 두고 다시 읽는 화면이다.');
  assert.deepEqual(pick(first, 'aic.fixture'), { package: 'aic.fixture', title: '쪽지', requires: { os: 'any', external: [] }, instances: [] });
  assert.deepEqual(pick(first, 'aic.story').instances, [made.instance]);
  // 고른 패키지만 온전한 모양이다. 소개 전체, 예 전부와 하는 일, 버전, 라이선스, 만든 곳이 있고 모르는 패키지는 알린다
  const chosen = (await call(ai, 'list_plugins', { document: doc, plugins: ['aic.about', 'aic.none'] })) as { plugins: Array<Record<string, any>>; unknownPlugins: string[]; unknownPluginsNote: string };
  assert.deepEqual(chosen.plugins, [
    {
      package: 'aic.about',
      title: '소개 쪽지',
      version: '0.1.0',
      about: about.manifest.about,
      examples: about.manifest.examples,
      requires: about.manifest.requires,
      osNote: OS_NOTE,
      license: fixture.manifest.license,
      maker: { kind: 'official' },
      instances: [],
    },
  ]);
  assert.equal(chosen.plugins[0]?.examples?.length, 3, '고르면 예가 모두 있다');
  assert.deepEqual(chosen.unknownPlugins, ['aic.none']);
  assert.match(chosen.unknownPluginsNote, /^aic\.none is not a plugin of the core on this computer/);

  const storyGuide = (runner.call(story, 'describe', []) as { aiGuide: string }).aiGuide;
  const fixtureGuide = (runner.call(fixture, 'describe', []) as { aiGuide: string }).aiGuide;
  const described = await call(ai, 'describe_document', { document: doc });
  assert.equal('availablePlugins' in described, false, '설치된 플러그인 전체는 list_plugins 에만 있다');
  assert.equal('aiGuide' in described, false, '편집 인스턴스의 쓰는 법도 guides 에 한 번만 있다');
  // 스토리는 넘기는 데이터를 밝히지만 그 선언은 늘 싣지 않고 guides: [패키지] 로 읽는다(rawdev 2026-12-10, 2026-12-09 에는 함께 실었다)
  const storyData = (runner.call(story, 'describe', []) as { data: unknown }).data;
  assert.deepEqual(described.guides, [{ package: 'aic.story', title: story.manifest.title, aiGuide: storyGuide }]);
  assert.deepEqual((await call(ai, 'describe_document', { document: doc, guides: ['aic.story'] })).guides, [{ package: 'aic.story', title: story.manifest.title, aiGuide: storyGuide, data: storyData }]);

  // 더하면 그 응답에 더한 화면의 쓰는 법이 있고, 같은 패키지를 둘 더해도 describe_document 에는 한 번이다
  const added = await call(ai, 'add_instance', { document: doc, request_id: 'add-fixture-1', base_revision: made.revision, package: 'aic.fixture' });
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(added.aiGuide, fixtureGuide);
  const second = await call(ai, 'add_instance', { document: doc, request_id: 'add-fixture-2', base_revision: added.revision, package: 'aic.fixture' });
  assert.equal(second.ok, true, JSON.stringify(second));
  const again = await call(ai, 'describe_document', { document: doc });
  assert.deepEqual(
    again.guides.map((g: { package: string }) => g.package),
    ['aic.story', 'aic.fixture'],
    '편집 인스턴스의 패키지가 먼저이고 패키지마다 한 번이다',
  );
  // 편집 화면이 아닌 화면의 사용법은 짧고, 전체는 describe_document guides 로 읽는다(rawdev 2026-12-09)
  assert.equal('aiGuide' in again.guides[1], false);
  assert.equal(again.guides[1].fullGuide, 'describe_document guides: ["aic.fixture"]');
  const full = await call(ai, 'describe_document', { document: doc, guides: ['aic.fixture'] });
  assert.equal(full.guides[0].aiGuide, fixtureGuide);
  const ids = again.instances.filter((i: { package: string }) => i.package === 'aic.fixture').map((i: { id: string }) => i.id);
  assert.equal(ids.length, 2);
  assert.deepEqual(pick(await list(), 'aic.fixture').instances, ids);
  // 거절된 더하기에는 쓰는 법을 싣지 않는다
  const refused = await call(ai, 'add_instance', { document: doc, request_id: 'add-none', base_revision: second.revision, package: 'aic.none' });
  assert.equal(refused.ok, false);
  assert.equal('aiGuide' in refused, false);
  await ai.close();
});

test('list_plugins: 작업 없이도 전체와 예의 부탁 전부를 주고, document 를 주면 그 작업의 인스턴스 id 가 붙는다. 없는 작업이면 거절한다', async () => {
  const ai = await connect();
  const bare = await call(ai, 'list_plugins', {});
  assert.deepEqual(
    bare.plugins.map((p: { package: string }) => p.package),
    ['aic.about', 'aic.fixture', 'aic.story'],
  );
  const aboutRow = bare.plugins.find((p: { package: string }) => p.package === 'aic.about');
  assert.equal(aboutRow.asks.length, 3, '예의 부탁이 모두 있다');
  assert.equal('examples' in aboutRow, false, '예마다 하는 일은 plugins 로 고를 때만이다');
  assert.equal(aboutRow.osNote, OS_NOTE);
  const aboutFull = (await call(ai, 'list_plugins', { plugins: ['aic.about'] })).plugins;
  assert.deepEqual([aboutFull.length, aboutFull[0].examples.length, aboutFull[0].about], [1, 3, about.manifest.about]);
  assert.ok(!('instances' in aboutRow), '작업을 주지 않으면 instances 칸이 없다');
  assert.ok(!('document' in bare));

  const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '플러그인 목록', plugin: 'aic.fixture' }));
  const withDoc = await call(ai, 'list_plugins', { document: made.documentId, doing: '쓸 수 있는 플러그인을 읽는 중입니다' });
  assert.equal(withDoc.document, made.documentId);
  assert.deepEqual(
    withDoc.plugins.map(({ instances: _i, ...p }: { instances: string[] }) => p),
    bare.plugins,
    '작업을 주어도 instances 밖의 칸은 같다',
  );
  assert.deepEqual(withDoc.plugins.find((p: { package: string }) => p.package === 'aic.fixture').instances, [made.instance]);

  const missing = await call(ai, 'list_plugins', { document: 'doc-없음' });
  assert.equal(missing.ok, false);
  await ai.close();
});

test('rename_instance 와 화면의 instance-title: 이름만 바꾸고 공통에 바로 넣는다. 편집 인스턴스가 아니어도 되고, 잘못된 요청은 거절한다', async () => {
  const ai = await connect();
  const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '이름 바꾸기', plugin: 'aic.story' }));
  const doc = made.documentId;
  const added = await call(ai, 'add_instance', { document: doc, request_id: 'add-fixture', base_revision: made.revision, package: 'aic.fixture' });
  assert.equal(added.ok, true, JSON.stringify(added));

  // AI 가 편집 인스턴스가 아닌 인스턴스의 이름을 바꾼다
  const renamed = await call(ai, 'rename_instance', { document: doc, request_id: 'rn-1', base_revision: added.revision, instance: added.instance, title: '  메모 분류  ', doing: '인스턴스 이름을 바꾸는 중입니다' });
  assert.equal(renamed.ok, true, JSON.stringify(renamed));
  assert.equal(renamed.instance, added.instance);
  assert.equal(renamed.summary, `Instance renamed: ${added.instance} from "쪽지" to "메모 분류"`);
  const described = await call(ai, 'describe_document', { document: doc });
  const row = described.instances.find((i: { id: string }) => i.id === added.instance);
  assert.equal(row.title, '메모 분류');
  assert.equal(row.package, 'aic.fixture');
  // 활성인 화면의 active 는 싣지 않는다(2026-12-10). describe_document 는 활성 화면만 싣는다
  assert.equal(row.active, undefined);
  assert.equal(described.editing.id, made.instance, '옮기지 않는다');

  // 같은 요청 id 로 다시 보내면 처음 응답을 돌려주고, 다른 내용이면 거절한다
  const replay = await call(ai, 'rename_instance', { document: doc, request_id: 'rn-1', base_revision: added.revision, instance: added.instance, title: '  메모 분류  ' });
  assert.deepEqual(replay, renamed);
  const reused = await call(ai, 'rename_instance', { document: doc, request_id: 'rn-1', base_revision: added.revision, instance: added.instance, title: '다른 이름' });
  assert.equal(reused.error, 'REQUEST_ID_REUSED');

  // 화면(사람 키)도 같은 요청으로 바꾼다. 지금 편집 인스턴스도 된다
  const human = await api(`/api/documents/${doc}/instance-title`, { method: 'POST', body: JSON.stringify({ base: renamed.revision, instance: made.instance, title: '소설 이야기' }) });
  assert.equal(human.ok, true, JSON.stringify(human));
  const instances = await api(`/api/documents/${doc}/instances`);
  assert.equal(instances.editing.title, '소설 이야기');
  const history = await api(`/api/documents/${doc}/changes`);
  assert.ok(JSON.stringify(history).includes(`Instance renamed: ${made.instance}`), '바꾼 것이 변경 기록에 남는다');

  // 잘못된 요청
  const bad = async (args: Record<string, unknown>) => (await call(ai, 'rename_instance', { document: doc, request_id: `bad-${Math.random()}`, base_revision: human.revision, ...args })).error;
  assert.equal(await bad({ instance: added.instance, title: '   ' }), 'INVALID_INPUT');
  assert.equal(await bad({ instance: added.instance, title: '가'.repeat(81) }), 'INVALID_INPUT');
  assert.equal(await bad({ instance: added.instance, title: '메모 분류' }), 'INVALID_INPUT', '같은 이름');
  assert.equal(await bad({ instance: 'p999', title: '없음' }), 'TARGET_NOT_FOUND');
  const noTitle = await api(`/api/documents/${doc}/instance-title`, { method: 'POST', body: JSON.stringify({ base: human.revision, instance: made.instance }) });
  assert.equal(noTitle.error, 'INVALID_INPUT');
  await ai.close();
});

test('list_documents: 작업마다 마지막 변경(합치기는 건너뜀)과 열린 옮기기 제안이 있는지가 붙는다(032 25절)', async () => {
  const ai = await connect();
  const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '다시 온 사람', plugin: 'aic.fixture' }));
  const doc = made.documentId;
  const added = await call(ai, 'add_instance', { document: doc, request_id: 'start-add', base_revision: made.revision, package: 'aic.about' });
  const renamed = await call(ai, 'rename_instance', { document: doc, request_id: 'start-rn', base_revision: added.revision, instance: added.instance, title: '시작 시험' });
  assert.equal(renamed.ok, true, JSON.stringify(renamed));
  const find = async () => ((await call(ai, 'list_documents', {})).documents as Array<Record<string, any>>).find((d) => d.id === doc)!;
  const before = await find();
  assert.equal(before.switchPending, false);
  assert.equal(before.lastChange.revision, renamed.revision);
  assert.equal(before.lastChange.name, 'AI');
  assert.equal(before.lastChange.participant, AI_ID);
  assert.equal(before.lastChange.summary, renamed.summary);
  assert.ok(!Number.isNaN(Date.parse(before.lastChange.at)));

  // AI 가 옮기기를 제안했다가 반대하고, AI 의 메모는 AI 쪽에 남아 있다가 사람의 동의가 합친다. 반대한 제안이라 동의는 AI 의 답을
  // 기다리며 열린 채 남는다. 마지막 변경은 그 합치기가 아니라 AI 의 메모다
  const proposed = await call(ai, 'propose_switch', { document: doc, request_id: 'start-prop', base_revision: renamed.revision, to: added.instance });
  assert.equal(proposed.ok, true, JSON.stringify(proposed));
  const declined = await call(ai, 'answer_switch', { document: doc, request_id: 'start-no', base_revision: proposed.revision, proposal: proposed.proposal.id, accept: false, reason: '아직 쓰는 중' });
  assert.equal(declined.proposal?.status, 'waiting_ai', JSON.stringify(declined));
  const memo = await call(ai, 'apply_operation', { document: doc, request_id: 'start-memo', base_revision: proposed.revision, steps: [{ op: 'core.memo.add', input: { text: '시작 시험 메모' } }] });
  assert.equal(memo.ok, true, JSON.stringify(memo));
  const agreed = await api(`/api/documents/${doc}/switch`, { method: 'POST', body: JSON.stringify({ base: memo.revision, proposal: proposed.proposal.id, action: 'agree' }) });
  assert.equal(agreed.proposal?.status, 'waiting_ai', JSON.stringify(agreed));
  const latest = (await api(`/api/documents/${doc}/waiting`)).latest;
  assert.notEqual(latest, memo.revision, '사람의 동의가 합치기를 남겼다');
  const after = await find();
  assert.equal(after.switchPending, true, '열린 옮기기 제안');
  assert.equal(after.lastChange.revision, memo.revision, '합치기는 건너뛴다');
  await ai.close();
});

test('read_concept: 글에 사람의 미반영 변경의 내용이 붙고, json 에 withOthers 가 있다. scope 는 id 하나와 id 목록을 받는다', async () => {
  const ai = await connect();
  const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '읽기', plugin: 'aic.story' }));
  const doc = made.documentId;
  const rows = await call(ai, 'apply_operation', {
    document: doc,
    request_id: 'r1',
    base_revision: made.revision,
    steps: [
      { op: 'row.add', as: '$s1', input: { list: 'scene', lines: ['영희가 도착한다'] } },
      { op: 'row.add', as: '$s2', input: { list: 'scene', lines: ['철수가 기다린다'] } },
      { op: 'row.add', input: { list: 'scene', lines: ['둘이 떠난다'] } },
    ],
  });
  assert.equal(rows.ok, true, JSON.stringify(rows));
  const s1 = rows.ids.$s1;
  const s2 = rows.ids.$s2;
  // 사람이 화면에서 node 를 더한다. AI 가 다음 요청을 보내기 전까지 AI 의 상태에는 없다
  const human = await api(`/api/documents/${doc}/operations`, { method: 'POST', body: JSON.stringify({ requestId: 'h1', base: rows.revision, steps: [{ op: 'node.add', input: { name: '눈 오는 역', kind: '장소' } }] }) });
  assert.equal(human.ok, true, JSON.stringify(human));
  const station = human.created[0];

  const text = await callText(ai, 'read_concept', { document: doc });
  assert.ok(text.includes(`- ${human.revision} Person: `), text);
  assert.ok(text.includes(`  - ${station} node added: {"kind":"장소","name":"눈 오는 역","note":""}`), text);

  const json = await call(ai, 'read_concept', { document: doc, form: 'json' });
  assert.equal(json.text, undefined);
  assert.ok(JSON.stringify(json.withOthers).includes('눈 오는 역'), '사람 화면과 같이 다른 참여자의 변경을 얹었다');
  assert.equal(JSON.stringify(json.body).includes('눈 오는 역'), false, 'body 는 AI 자기 상태다');
  assert.equal(json.othersPending[0].revision, human.revision);

  // scope: 하나는 { target }, 목록은 { targets }
  const label = (t: string) => t.split('\n').find((l) => l.startsWith(`Work ${doc}, screen`))!;
  const one = label(await callText(ai, 'read_concept', { document: doc, scope: s1 }));
  const listOfOne = label(await callText(ai, 'read_concept', { document: doc, scope: [s1] }));
  const both = label(await callText(ai, 'read_concept', { document: doc, scope: [s1, s2] }));
  const whole = label(await callText(ai, 'read_concept', { document: doc, scope: [] }));
  assert.match(one, /Read scenes /);
  assert.equal(listOfOne, one);
  assert.notEqual(both, one);
  assert.match(whole, /Read everything/);
  const bothJson = await call(ai, 'read_concept', { document: doc, scope: [s1, s2], form: 'json' });
  const scenes = (r: { body: { scenes: Array<{ id: string }> } }) => r.body.scenes.map((x) => x.id).sort();
  assert.deepEqual(scenes(bothJson), [s1, s2].sort());
  // 호스트 API 도 같다. scope 는 하나, targets 는 쉼표로 이은 목록이다
  assert.deepEqual(scenes(await api(`/api/documents/${doc}/concept?scope=${s1}`)), [s1]);
  assert.deepEqual(scenes(await api(`/api/documents/${doc}/concept?targets=${s1},${s2}`)), [s1, s2].sort());

  // begin_generation 도 id 하나를 목록 하나로 받는다
  const begin = async (id: string, scope: unknown) => JSON.parse((await callText(ai, 'begin_generation', { document: doc, request_id: id, base_revision: human.revision, scope })).split('\n\nMaterial text\n')[0]);
  const g1 = await begin('g1', s1);
  assert.equal(g1.ok, true, JSON.stringify(g1));
  assert.deepEqual(g1.sections.map((x: { key: string }) => x.key), [s1]);
  const g2 = await begin('g2', [s1, s2]);
  assert.deepEqual(g2.sections.map((x: { key: string }) => x.key), [s1, s2]);
  await ai.close();
});
