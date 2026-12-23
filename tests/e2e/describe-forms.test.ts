// describe_document 의 짧은 모양과 온전한 모양(rawdev 2026-12-09). 처음 실제 사용에서 AI 가 받은 글의 대부분이 describe_document 와 read_memos
// 였다. describe_document 는 조작을 이름, 요약, 입력 칸 이름으로만 싣고, 편집 화면이 아닌 화면의 사용법은 짧게 싣는다. AI 는 조작을 처음 쓰기 전에
// operations 로, 다른 화면에서 일하기 전에 guides 로 온전한 모양을 읽는다. 모르는 조작과 코어 조작의 입력이 틀려 거절되면 그 읽는 방법이 거절 글에 있다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, CORE_OPERATION_DESCRIPTIONS, Engine, HUMAN_ID, OPERATIONS_NOTE, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { GUIDE } from '../../packages/core/src/mcp/mcp.ts';
import { TOOL_GUIDE } from '../../packages/core/src/mcp/tool-guide.ts';
import { fixture } from '../fixtures/fixture-plugin.ts';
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
  const plugins = new Map([story, fixture].map((p) => [p.manifest.id, p]));
  server = await startCoreServer({ engine: new Engine(storage, runner, plugins), auth, plugins, port: 0 });
});

after(async () => {
  await server.close();
  await storage.close();
});

async function connect() {
  const client = new Client({ name: 'forms-ai', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  return client;
}
const callText = async (c: Client, tool: string, args: Record<string, unknown>) => ((await c.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
const call = async (c: Client, tool: string, args: Record<string, unknown>) => JSON.parse(await callText(c, tool, args));
const storyOps = () => (runner.call(story, 'describe', []) as { operations: Array<{ op: string; input: Record<string, string>; summary: string; example?: unknown }> }).operations;

/** 스토리 작업 하나와 쪽지 화면 하나. 편집 화면은 스토리(p1)다. */
async function work(ai: Client, title: string) {
  const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title, plugin: 'aic.story' }));
  assert.equal(made.ok, true, JSON.stringify(made));
  const added = await call(ai, 'add_instance', { document: made.documentId, request_id: `add-${title}`, base_revision: made.revision, package: 'aic.fixture' });
  assert.equal(added.ok, true, JSON.stringify(added));
  return { doc: made.documentId, base: added.revision as string };
}

test('describe_document: 조작은 이름, 요약, 입력 칸 이름만이고, 넘기기의 선언은 guides: [패키지] 로 받는 전체 사용법에만 있고(rawdev 2026-12-10), 편집 화면이 아닌 화면의 사용법은 짧다', async () => {
  const ai = await connect();
  const { doc } = await work(ai, '짧은 설명');
  const text = await callText(ai, 'describe_document', { document: doc });
  const d = JSON.parse(text);
  // 조작은 한 줄씩의 글이다(2026-12-10). "- 이름 (칸 이름): 요약" 이고 칸의 설명(input)과 예(example)가 없다
  assert.equal(typeof d.operations, 'string');
  const opLines = (d.operations as string).split('\n');
  assert.equal(opLines.length, storyOps().length + CORE_OPERATION_DESCRIPTIONS.length);
  for (const l of opLines) assert.match(l, /^- [a-z][\w.]*( \([^)]*\))?( \[usesArtifact\])?: \S/, l);
  const op = (name: string) => opLines.find((l) => l.startsWith(`- ${name} (`) || l.startsWith(`- ${name}:`) || l.startsWith(`- ${name} [`));
  assert.equal(op('core.memo.add'), `- core.memo.add (text, external): ${CORE_OPERATION_DESCRIPTIONS[0].summary}`);
  assert.equal(op('para.edit'), `- para.edit (para, edits): ${storyOps().find((o) => o.op === 'para.edit')!.summary}`, '요약은 그대로다');
  assert.equal(d.operationsNote, OPERATIONS_NOTE);
  assert.ok(OPERATIONS_NOTE.length < 140, OPERATIONS_NOTE);
  for (const o of storyOps()) if (o.example !== undefined) assert.ok(!(d.operations as string).includes(JSON.stringify(o.example)), `${o.op} 의 예가 없다`);
  // 다른 칸과 같은 칸과 빈 칸은 싣지 않는다(2026-12-10). 편집 화면은 editing, 플러그인의 id 와 버전은 instances 에 있다
  for (const k of ['editingText', 'id', 'version', 'title', 'instance', 'memoDataVersion', 'switch_proposal', 'moved', 'groups', 'connections', 'links', 'archivedCount', 'coreMarkGuide']) assert.equal(k in d, false, k);
  assert.deepEqual(d.editing, { id: 'p1', title: 'Story List', kind: 'concept' });
  // 화면마다는 개념 화면의 kind, dataVersion, 활성인 active, 그룹 밖의 group 을 뺀다
  for (const i of d.instances) for (const k of ['kind', 'dataVersion', 'active', 'group']) assert.equal(k in i, false, `${i.id} ${k}`);
  assert.deepEqual(d.instances.map((i: { id: string; package: string }) => [i.id, i.package]), [['p1', 'aic.story'], ['p2', 'aic.fixture']]);
  // 줄인 뒤의 JSON 은 들여 쓰지 않는다
  assert.ok(!text.includes('\n '), '들여 쓰기가 없다');
  // 고치기 전 스토리 하나의 작업은 3만 자쯤이었다. 그 가운데 조작이 1만 5천 자였다
  assert.ok(text.length < 21_000, `${text.length}`);
  // 넘기기의 선언은 늘 싣지 않는다. 화면 줄의 exports, imports 가 있다는 것만 알리고, 선언은 guides: [패키지] 로 읽는다(rawdev 2026-12-10, 2026-12-09
  // 에는 편집 화면의 guides 항목에 실었다. 스토리 하나에 2천 자가 넘었다)
  assert.equal('data' in d, false);
  assert.equal(d.guides[0].package, 'aic.story');
  assert.equal(d.guides[0].aiGuide, (runner.call(story, 'describe', []) as { aiGuide: string }).aiGuide, '편집 화면의 사용법은 전체다');
  assert.deepEqual([d.guides[0].data, d.guides[0].dataNotice], [undefined, undefined]);
  assert.deepEqual([d.instances[0].exports, d.instances[0].imports], ['list', ['list']], '화면 줄에는 모양의 이름이 있다');
  const [storyFull] = (await call(ai, 'describe_document', { document: doc, guides: ['aic.story'] })).guides;
  assert.equal(storyFull.data.exports.shape, 'list');
  assert.equal(storyFull.aiGuide, d.guides[0].aiGuide);
  // 다른 화면은 이름, 한 줄 소개, 전체를 읽는 방법이다
  assert.deepEqual(d.guides[1], { package: 'aic.fixture', title: '쪽지', purpose: d.guides[1].purpose, fullGuide: 'describe_document guides: ["aic.fixture"]' });
  assert.ok(d.guides[1].purpose.length > 0 && d.guides[1].purpose.length < 200, d.guides[1].purpose);
  await ai.close();
});

test('describe_document operations: 물은 조작의 온전한 모양(칸의 설명과 예)만 돌려주고, 코어 조작도 되며, 모르는 이름은 unknownOperations 로 알린다', async () => {
  const ai = await connect();
  const { doc } = await work(ai, '조작 모양');
  const forms = await call(ai, 'describe_document', { document: doc, operations: ['para.edit', 'core.memo.edit', 'node.nope', 'para.edit'] });
  assert.deepEqual(forms.operations, [storyOps().find((o) => o.op === 'para.edit'), CORE_OPERATION_DESCRIPTIONS.find((o) => o.op === 'core.memo.edit')]);
  assert.ok(forms.operations[0].example, '예가 있다');
  assert.deepEqual(forms.unknownOperations, ['node.nope']);
  assert.match(forms.unknownOperationsNote, /^node\.nope is not an operation of the editing screen p1 or of the core\. The operations are: node\.add, .*core\.intent\.edit, core\.brief\.set, core\.brief\.edit, core\.question\.add, core\.question\.answer, core\.question\.accept, core\.question\.remove\. For the operations of another screen, call describe_document with operations and instance: that screen's id$/);
  // 묻지 않은 것(화면 목록, 사용법, 저장소)은 싣지 않는다
  for (const k of ['instances', 'guides', 'storage', 'work_folder', 'connections']) assert.equal(k in forms, false, k);
  // editingText 는 editing 과 같아 AI 에게는 싣지 않는다(2026-12-10)
  assert.equal('editingText' in forms, false);
  assert.equal(forms.editing.id, 'p1');
  const all = await call(ai, 'describe_document', { document: doc, operations: 'all' });
  assert.deepEqual(all.operations.map((o: { op: string }) => o.op), [...storyOps().map((o) => o.op), ...CORE_OPERATION_DESCRIPTIONS.map((o) => o.op)]);
  assert.equal('unknownOperations' in all, false);
  // 빈 목록은 받지 않는다
  const empty = await ai.callTool({ name: 'describe_document', arguments: { document: doc, operations: [] } });
  assert.equal(empty.isError, true);
  await ai.close();
});

test('describe_document guides: 패키지나 인스턴스 id 로 그 화면의 사용법 전체(aiGuide 와 data)를 읽고, 작업에 없는 것은 unknownGuides 다', async () => {
  const ai = await connect();
  const { doc } = await work(ai, '사용법 전체');
  const read = await call(ai, 'describe_document', { document: doc, guides: ['aic.fixture', 'p1', 'aic.none'] });
  assert.deepEqual(
    read.guides.map((g: { package: string; aiGuide: string }) => [g.package, g.aiGuide]),
    [
      ['aic.fixture', (runner.call(fixture, 'describe', []) as { aiGuide: string }).aiGuide],
      ['aic.story', (runner.call(story, 'describe', []) as { aiGuide: string }).aiGuide],
    ],
  );
  assert.equal(read.guides[1].data.exports.shape, 'list');
  assert.deepEqual(read.unknownGuides, ['aic.none']);
  assert.equal('operations' in read, false);
  const both = await call(ai, 'describe_document', { document: doc, guides: 'all', operations: ['core.memo.add'] });
  assert.deepEqual([both.guides.map((g: { package: string }) => g.package), both.operations.map((o: { op: string }) => o.op)], [['aic.fixture', 'aic.story'], ['core.memo.add']]);
  await ai.close();
});

test('입력이 틀린 거절은 온전한 모양을 읽는 방법을 알린다: 모르는 플러그인 조작, 모르는 코어 조작, 칸이 빈 코어 조작. 아는 플러그인 조작의 거절과 찾아 바꾸기가 맞지 않은 거절에는 붙이지 않는다', async () => {
  const ai = await connect();
  const { doc, base } = await work(ai, '거절');
  const refused = async (steps: unknown[]) => {
    const r = await call(ai, 'apply_operation', { document: doc, request_id: `bad-${Math.random()}`, base_revision: base, steps });
    assert.equal(r.ok, false, JSON.stringify(r));
    return r as { error: string; reason?: string; summary: string };
  };
  const unknown = await refused([{ op: 'node.nope', input: {} }]);
  assert.equal(unknown.error, 'INVALID_INPUT');
  assert.match(unknown.summary, /^Unknown operation node\.nope\. See the list of operations in describe_document\. describe_document lists the operations of the editing screen and the core; read the full form of one with describe_document operations: \["its name"\]$/);
  // 아는 플러그인 조작의 거절은 그대로다. 플러그인의 거절에는 까닭이 없어 칸이 틀린 것인지 찾아 바꾸기가 맞지 않은 것인지 가리지 못한다
  const wrong = await refused([{ op: 'row.add', input: { list: 'nope' } }]);
  assert.equal(wrong.error, 'INVALID_INPUT');
  assert.doesNotMatch(wrong.summary, /describe_document operations/);
  const core = await refused([{ op: 'core.memo.nope', input: {} }]);
  assert.match(core.summary, /^Unknown core operation core\.memo\.nope\. The core operations are core\.memo\.add, core\.memo\.edit, core\.memo\.update, core\.memo\.remove, core\.link\.add, core\.link\.update, core\.link\.remove, core\.intent\.set, core\.intent\.edit, core\.brief\.set, core\.brief\.edit, core\.question\.add, core\.question\.answer, core\.question\.accept, core\.question\.remove\. describe_document lists the operations/);
  const empty = await refused([{ op: 'core.memo.add', input: { content: '칸 이름이 틀렸다' } }]);
  assert.match(empty.summary, /If you are not sure of the input fields of core\.memo\.add, read its full form with describe_document operations: \["core\.memo\.add"\]$/);
  // 여러 조작이면 몇 번째인지가 앞에 있다
  const second = await refused([{ op: 'core.memo.add', input: { text: '됨' } }, { op: 'core.memo.add', input: {} }]);
  assert.match(second.summary, /^Operation 2 \(core\.memo\.add\): .*describe_document operations: \["core\.memo\.add"\]$/);
  // 찾아 바꾸기가 맞지 않은 것은 입력의 모양이 아니므로 붙이지 않는다
  const added = await call(ai, 'apply_operation', { document: doc, request_id: 'memo-1', base_revision: base, steps: [{ op: 'core.memo.add', as: '$m', input: { text: '바다가 보인다' } }] });
  assert.equal(added.ok, true, JSON.stringify(added));
  const missed = await call(ai, 'apply_operation', { document: doc, request_id: 'memo-2', base_revision: added.revision, steps: [{ op: 'core.memo.edit', input: { memo: added.ids.$m, edits: [{ find: '하늘', replace: '땅' }] } }] });
  assert.equal(missed.reason, 'edit_not_found');
  assert.doesNotMatch(missed.summary, /describe_document operations/);
  await ai.close();
});

test('안내문과 도구 설명: 조작을 처음 쓰기 전에 operations 로, 다른 화면에서 일하기 전에 guides 로 온전한 모양을 읽으라고 한다. 메모는 처음만 보이고 글 전체는 ids 다', async () => {
  // 안내문에는 조작의 온전한 모양을 읽으라는 한 줄만 남았다. 다른 화면의 guides 와 메모의 짧은 모양은 도구 설명에 있다(draft_guide_split.md 부록 A)
  assert.match(GUIDE, /call describe_document once; before you first use an operation in this conversation, get its full form with describe_document operations: \[the operation names\]\./);
  const ai = await connect();
  const tools = (await ai.listTools()).tools;
  const tool = (name: string) => tools.find((t) => t.name === name)!;
  const describe = tool('describe_document');
  // 도구 설명은 짧고 온전한 규칙은 read_tool_guide 의 절에 있다(rawdev 2026-12-19)
  assert.match(describe.description!, /with operations or guides it gives their full form, read before first use/);
  assert.match(TOOL_GUIDE.describe_document, /Before you use an operation for the first time in this conversation, call it with operations: \[the operation names\]/);
  assert.match(TOOL_GUIDE.describe_document, /A screen's data declarations \(data: what export_data gives and what import_data takes, field by field\) are only in its full guide\. Before you move data into or out of a screen, and before you work on another screen, call it with guides: \[its package\] to get its full guide, and with operations and instance \(that screen's id\) to get its operations\./);
  assert.match(TOOL_GUIDE.import_data, /data\.imports in the full guide of the target \(describe_document guides: \[the target's package\]\)/);
  assert.deepEqual(['operations', 'guides'].map((k) => k in (describe.inputSchema.properties ?? {})), [true, true]);
  // apply_operation 의 설명은 안내문과 같은 말을 되풀이하지 않는다(2026-12-10)
  assert.match(tool('apply_operation').description!, /The list of operations is in describe_document\./);
  assert.doesNotMatch(tool('apply_operation').description!, /full form|\\uXXXX/);
  assert.match(TOOL_GUIDE.read_memos, /Without ids and query, each memo shows its id, its length, the start of its text and its attached stickers, not the full text/);
  assert.match(TOOL_GUIDE.read_concept, /- memos: .*If left out, each memo shows only its id, its length and the start of its text/);
  await ai.close();
});
