// 결과물 건네기와 화면의 결과물 읽기의 끝에서 끝까지(033 4.1절, 4.2절, 5절, 6절의 "화면 읽기", "화면의 들이기").
// AI 는 MCP 도구로, 사람의 플러그인 화면은 실제 host.js 의 METHODS 와 api 를 vm 으로 돌려 실제 호스트 API 로 보낸다.
import { koreanHost } from './host-lang.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { artifactSections, type ArtifactListItem, type ArtifactSectionsRead, type Cause, type RevisionId } from '@aic/protocol';
import { AI_ID, Auth, Engine, Generations, HUMAN_ID, openStorage, Reads, Switches, type InstanceContent, type Storage } from '../../packages/core/src/index.ts';
import { GUIDE } from '../../packages/core/src/mcp/mcp.ts';
import { TOOL_GUIDE } from '../../packages/core/src/mcp/tool-guide.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { fixture } from '../fixtures/fixture-plugin.ts';
import { runner, story } from '../conformance/helpers.ts';

let storage: Storage;
let server: CoreServer;
let engine: Engine;
let aiKey: string;
let humanKey: string;
let n = 0;
const rid = () => `e2e-art-${(n += 1)}`;

before(async () => {
  storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([
    [story.manifest.id, story],
    [fixture.manifest.id, fixture],
  ]);
  engine = new Engine(storage, runner, plugins);
  server = await startCoreServer({ engine, auth, plugins, port: 0 });
});

after(async () => {
  await server.close();
  await storage.close();
});

async function connect() {
  const client = new Client({ name: 'artifact-ai', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  return client;
}
const callText = async (c: Client, tool: string, args: Record<string, unknown>) => ((await c.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
const call = async (c: Client, tool: string, args: Record<string, unknown>) => JSON.parse(await callText(c, tool, args));

const TEXT = ['영희가 역에 닿았다 🚉.', '👨‍👩‍👧 가족이 기다렸다 🇰🇷.', '밤이 깊었다 🌙 é.'];

/**
 * 스토리 작업(p1)에 장면 넷을 두고, 장면 셋을 쓴 결과물을 만든다(넷째는 본문에 없다). 쪽지 인스턴스 p2 를 더하고 옮긴다.
 * 같은 저장에 다른 작업을 만들어 결과물 둘(art1, art2)을 둔다.
 */
async function setup() {
  const reads = new Reads(engine);
  const gens = new Generations(engine, reads);
  const sw = new Switches(engine);
  const made = await engine.createDocument({ participant: AI_ID }, { title: '결과물 화면', plugin: 'aic.story' });
  const doc = made.documentId;
  const ai = { documentId: doc, participant: AI_ID };
  const human = { documentId: doc, participant: HUMAN_ID };
  const latest = () => storage.transaction(doc, async (t) => (await t.latestRevision())!);
  const r = await engine.apply(ai, {
    requestId: rid(),
    base: made.revision,
    steps: [1, 2, 3, 4].map((i) => ({ op: 'row.add', as: `$장면${i}`, input: { list: 'scene', lines: [`장면 ${i} 의 줄`] } })),
  });
  assert.ok(r.ok, JSON.stringify(r));
  const scenes = [1, 2, 3, 4].map((i) => r.ids[`$장면${i}`]);
  const h = await engine.apply(human, { requestId: rid(), base: r.revision, steps: [{ op: 'node.add', input: { name: '사람' } }] });
  assert.ok(h.ok);
  const g = await gens.begin(ai, { requestId: rid(), base: h.revision, scope: scenes, medium: 'text' });
  assert.ok(g.ok, JSON.stringify(g));
  const f = await gens.finish(ai, { generation: g.generation, body: scenes.slice(0, 3).map((k, i) => `<<${k}>>\n${TEXT[i]}`).join('\n\n') });
  assert.ok(f.ok, JSON.stringify(f));
  const added = await engine.addInstance(ai, { requestId: rid(), base: await latest(), package: 'aic.fixture', title: '쪽지함' });
  assert.ok(added.ok);
  const p = await sw.propose(ai, { requestId: rid(), base: await latest(), to: 'p2' });
  assert.ok(p.ok);
  const c = await sw.act(human, { requestId: rid(), base: await latest(), proposal: p.proposal.id, action: 'agree' });
  assert.ok(c.ok && c.switched);

  const other = await engine.createDocument({ participant: AI_ID }, { title: '다른 작업', plugin: 'aic.story' });
  const ai2 = { documentId: other.documentId, participant: AI_ID };
  const os = await engine.apply(ai2, { requestId: rid(), base: other.revision, steps: [{ op: 'row.add', as: '$장면', input: { list: 'scene', lines: ['다른 장면'] } }] });
  assert.ok(os.ok);
  for (const text of ['첫째', '둘째']) {
    const og = await gens.begin(ai2, { requestId: rid(), base: os.revision, scope: [os.ids.$장면], medium: 'text' });
    assert.ok(og.ok);
    assert.ok((await gens.finish(ai2, { generation: og.generation, body: `<<${os.ids.$장면}>>\n${text}` })).ok);
  }
  const versions = () =>
    storage.transaction(doc, async (t) => [...(await engine.history.commonState(t)).values()].filter((x) => x.type === 'instance').map((x) => (x.content as InstanceContent).version));
  const cause = (rev: RevisionId) => storage.transaction(doc, async (t) => (await t.revision(rev))!.cause as Cause);
  return { doc, ai, human, scenes, artifact: f.artifact, latest, versions, cause, gens };
}

test('MCP: apply_operation 의 artifact 칸과 설명(안내문의 결과물 단락을 옮김), describe_document 의 usesArtifact. 건넨 결과물은 원인과 read_changes 에 남는다', async () => {
  const t = await setup();
  const [A, B, C] = t.scenes;
  const client = await connect();
  try {
    const apply = (await client.listTools()).tools.find((x) => x.name === 'apply_operation')!;
    const artifactSchema = (apply.inputSchema.properties as Record<string, { description?: string; properties?: Record<string, { description?: string }>; additionalProperties?: unknown }>).artifact;
    assert.ok(artifactSchema, 'artifact 칸이 있다');
    // 칸의 설명은 짧고, 온전한 규칙은 read_tool_guide 의 apply_operation 절에 있다(rawdev 2026-12-19)
    assert.match(TOOL_GUIDE.apply_operation, /keys are the section keys produced by prepareGeneration of the plugin that made the output \(scene ids, for a story\)/);
    assert.match(artifactSchema.description!, /usesArtifact/);
    assert.equal(artifactSchema.additionalProperties, false, '모르는 칸은 받지 않는다');
    // 안내문의 결과물 단락은 칸의 설명으로 옮겼다(draft_guide_split.md 2.3절 Outputs 4번). 그 칸을 쓸 때만 필요하기 때문이다. 칸에는 사람과 정했을 때만이라는
    // 말이 남고, 온전한 글은 도구의 절에 있다
    assert.match(artifactSchema.description!, /only when decided with the person/);
    assert.match(TOOL_GUIDE.apply_operation, /when you and the person decided to use it as the basis for further writing; an output is not decided until it is brought in/);
    assert.ok(!GUIDE.includes('bring it in by attaching artifact') && !client.getInstructions()?.includes('bring it in by attaching artifact'));

    const described = await call(client, 'describe_document', { document: t.doc });
    // AI 가 받는 조작 목록은 조작마다 한 줄이고, 결과물을 쓰는 조작은 이름 뒤에 [usesArtifact] 가 붙는다(2026-12-10)
    const opLine = (name: string) => (described.operations as string).split('\n').find((l) => l.startsWith(`- ${name} `) || l.startsWith(`- ${name}:`))!;
    assert.match(opLine('note.import'), /^- note\.import[^:]* \[usesArtifact\]: /);
    assert.doesNotMatch(opLine('note.add'), /usesArtifact/);

    const base = await t.latest();
    const r = await call(client, 'apply_operation', { document: t.doc, request_id: 'mcp-1', base_revision: base, steps: [{ op: 'note.import' }], artifact: { id: t.artifact, keys: [C, A] } });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual((await t.cause(r.revision)).artifact, { id: t.artifact, keys: [A, C] });
    const hist = await call(client, 'read_history', { document: t.doc, at: r.revision });
    assert.deepEqual(hist.cause.artifact, { id: t.artifact, keys: [A, C] });
    assert.deepEqual(
      hist.changes.filter((ch: { type: string }) => ch.type === 'note').map((ch: { after: { text: string; source: { key: string } } }) => [ch.after.source.key, ch.after.text]),
      [
        [A, TEXT[0]],
        [C, TEXT[2]],
      ],
    );
    // 키 이름을 잘못 적으면 MCP 입력 검사에서 막히고 아무것도 쓰지 않는다
    const before = await t.latest();
    let refused = false;
    try {
      const bad = (await client.callTool({ name: 'apply_operation', arguments: { document: t.doc, request_id: 'mcp-2', base_revision: before, steps: [{ op: 'note.import' }], artifact: { id: t.artifact, key: [B] } } })) as { isError?: boolean };
      refused = bad.isError === true;
    } catch {
      refused = true;
    }
    assert.ok(refused);
    // 빈 keys 는 코어가 AI 와 화면에 같은 검사로 거절한다
    const empty = await call(client, 'apply_operation', { document: t.doc, request_id: 'mcp-3', base_revision: before, steps: [{ op: 'note.import' }], artifact: { id: t.artifact, keys: [] } });
    assert.equal(empty.error, 'INVALID_INPUT');
    assert.equal(await t.latest(), before);
    const changes = await callText(client, 'read_changes', { document: t.doc });
    assert.match(changes, new RegExp(`- ${r.revision} .*Operated with ${A}, ${C} of output ${t.artifact} handed over`));
  } finally {
    await client.close();
  }
});

const host = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8');

function slice(from: string, to: string): string {
  const a = host.indexOf(from);
  const b = host.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
  return host.slice(a, b);
}

/** host.js 의 api, 모양 검사, METHODS 를 그대로 돌린다. 통신은 실제 호스트 API 로 간다. */
function screen(doc: string, shownInstance: string) {
  const code = [
    slice('async function api(path, init = {}) {', '\nfunction post(msg)'),
    slice('function isSteps(steps) {', '\nfunction newRequestId()'),
    slice('const METHODS = {', '\nfunction validMessage(d)'),
  ].join('\n');
  const env = vm.createContext({
    // api 의 다른 작업을 기다리는 표시(host-busy-note.test.ts 에서 본다)
    busyStart: () => null,
    busyEnd: () => undefined,
    ...koreanHost(),
    URLSearchParams,
    fetch: (p: string, init: RequestInit) => fetch(`${server.url}${p}`, init),
    key: humanKey,
    documentId: doc,
    shownInstance,
    newRequestId: () => rid(),
    // 기다림 창은 DOM 을 쓰므로 이 시험에서는 비워 둔다
    startWait: () => {},
    endWait: () => {},
    endWaitAfterDraw: () => {},
  });
  vm.runInContext(code, env);
  // vm 안에서 만든 객체는 다른 실행 문맥의 것이라 JSON 으로 옮겨 견준다
  const method = async (name: string, params?: unknown) => JSON.parse(JSON.stringify(await (vm.runInContext(`(p) => METHODS.${name}(p)`, env) as (p: unknown) => Promise<unknown>)(params)));
  return { env, method };
}

test('화면 읽기: readArtifacts 는 목록(만든 인스턴스 포함)과 구간, 빠진 장면을 돌려주고, 다른 작업의 id 는 TARGET_NOT_FOUND 다. 읽기는 revision 도 버전 revision 도 만들지 않는다', async () => {
  const t = await setup();
  const [A, B, C, D] = t.scenes;
  const s = screen(t.doc, 'p2');
  const before = { latest: await t.latest(), versions: await t.versions() };
  const list = await s.method('readArtifacts');
  assert.equal(list.ok, true);
  assert.deepEqual(list.artifacts.map((a: { id: string; instance: string }) => [a.id, a.instance]), [[t.artifact, 'p1']], '쪽지 화면이 스토리 인스턴스에서 만든 결과물을 읽는다');
  assert.equal(list.artifacts[0].createdBy, 'AI');
  assert.deepEqual(list.artifacts[0].scenes.map((x: { key: string }) => x.key), [A, B, C, D]);
  const one = await s.method('readArtifacts', { artifact: t.artifact });
  assert.equal(one.ok, true);
  assert.equal(one.instance, 'p1');
  // 실제 응답의 칸이 공개 타입(ArtifactSectionsRead)과 같다. 목록의 scenes 는 하나 읽기에 없다(Sol 033 구현 리뷰 F2)
  const detailKeys: Array<keyof ArtifactSectionsRead | 'ok'> = ['ok', 'id', 'generation', 'instance', 'basis', 'unconfirmed', 'createdBy', 'createdAt', 'sections', 'missing'];
  assert.deepEqual(Object.keys(one).sort(), [...detailKeys].sort());
  const listKeys: Array<keyof ArtifactListItem> = ['id', 'generation', 'instance', 'basis', 'unconfirmed', 'scenes', 'createdBy', 'createdAt'];
  assert.deepEqual(Object.keys(list.artifacts[0]).sort(), [...listKeys].sort());
  assert.deepEqual(one.sections.map((x: { key: string; text: string }) => [x.key, x.text]), [
    [A, TEXT[0]],
    [B, TEXT[1]],
    [C, TEXT[2]],
  ]);
  assert.deepEqual(one.missing.map((x: { key: string }) => x.key), [D]);
  assert.equal(one.text, undefined, '구간만 돌려준다');
  // 같은 변환이다: 저장된 글과 대응에 공용 함수를 적용한 것과 같다
  const stored = await storage.transaction(t.doc, async (x) => {
    const a = (await x.artifact(t.artifact))!;
    return artifactSections((await x.blob(a.digest))!, a.mapping);
  });
  assert.deepEqual(one.sections, stored);
  // 다른 작업에만 있는 art2
  const foreign = await s.method('readArtifacts', { artifact: 'art2' });
  assert.equal(foreign.ok, false);
  assert.equal(foreign.error, 'TARGET_NOT_FOUND');
  await assert.rejects(s.method('readArtifacts', { artifact: 7 }), (e: Error) => /결과물 id/.test(e.message));
  assert.deepEqual({ latest: await t.latest(), versions: await t.versions() }, before);
});

test('화면의 들이기: applyOperation 이 artifact 칸을 검사해 그대로 넘기고, AI 의 요청과 같은 검사를 지난다', async () => {
  const t = await setup();
  const [A, , C, D] = t.scenes;
  const s = screen(t.doc, 'p2');
  const read = await s.method('readArtifacts', { artifact: t.artifact });
  const r = await s.method('applyOperation', { base: await t.latest(), steps: [{ op: 'note.import' }], artifact: { id: t.artifact, keys: [C, A] } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual((await t.cause(r.revision)).artifact, { id: t.artifact, keys: [A, C] });
  const notes = await storage.transaction(t.doc, async (x) => (await x.changesOf(r.revision)).filter((c) => c.type === 'note').map((c) => c.after as { text: string; source: { key: string } }));
  // 화면이 미리 본 구간과 플러그인이 받은 구간이 같다
  assert.deepEqual(
    notes.map((x) => ({ key: x.source.key, text: x.text })),
    read.sections.filter((x: { key: string }) => x.key === A || x.key === C).map((x: { key: string; text: string }) => ({ key: x.key, text: x.text })),
  );
  const before = await t.latest();
  // 모양이 틀리면 호스트가 보내지 않는다. 모르는 칸(key)도 받지 않는다
  for (const bad of ['art1', { id: t.artifact, key: [A] }, { id: 3 }, { id: t.artifact, keys: 'x' }, null]) {
    await assert.rejects(s.method('applyOperation', { base: before, steps: [{ op: 'note.import' }], artifact: bad }), (e: Error) => /결과물 칸/.test(e.message));
  }
  // 빈 keys, 본문에 없는 장면, 다른 작업의 결과물은 코어가 AI 의 요청과 같게 거절한다
  assert.equal((await s.method('applyOperation', { base: before, steps: [{ op: 'note.import' }], artifact: { id: t.artifact, keys: [] } })).error, 'INVALID_INPUT');
  const missing = await s.method('applyOperation', { base: before, steps: [{ op: 'note.import' }], artifact: { id: t.artifact, keys: [D] } });
  assert.deepEqual([missing.error, missing.reason], ['INVALID_INPUT', 'artifact_key_missing']);
  assert.equal((await s.method('applyOperation', { base: before, steps: [{ op: 'note.import' }], artifact: { id: 'art2' } })).error, 'TARGET_NOT_FOUND');
  // 편집 인스턴스가 아닌 화면에서 보낸 들이기는 그 화면(p1, 스토리)의 플러그인으로 간다(rawdev 2026-12-11). 스토리는 note.import 를 모르므로
  // 거절되고 아무것도 바뀌지 않는다
  const story = screen(t.doc, 'p1');
  const refused = await story.method('applyOperation', { base: before, steps: [{ op: 'note.import' }], artifact: { id: t.artifact } });
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.error, 'INVALID_INPUT', JSON.stringify(refused));
  assert.equal(await t.latest(), before);
});

test('MCP read_artifact: artifact 를 빼면 이 작업의 결과물 목록, 주면 재료 글과 본문과 만든 뒤 바뀐 것이다. 다른 작업의 결과물은 내주지 않는다', async () => {
  const t = await setup();
  const client = await connect();
  try {
    const list = await call(client, 'read_artifact', { document: t.doc });
    assert.equal(list.ok, true);
    assert.deepEqual(
      list.artifacts.map((a: ArtifactListItem) => a.id),
      [t.artifact],
    );
    const text = await callText(client, 'read_artifact', { document: t.doc, artifact: t.artifact });
    const MAT = '\n\nMaterial text\n';
    const BODY = '\n\nBody\n';
    const head = JSON.parse(text.slice(0, text.indexOf(MAT)));
    assert.equal(head.ok, true);
    assert.equal(head.id, t.artifact);
    assert.equal(head.sections.length, 3);
    assert.ok('changes' in head, '만든 뒤 바뀐 것');
    assert.equal(head.material, undefined, '재료 글은 JSON 밖에 한 번만 싣는다');
    const material = text.slice(text.indexOf(MAT) + MAT.length, text.indexOf(BODY));
    assert.match(material, /장면 1 의 줄/, '그 생성의 재료 글');
    const body = text.slice(text.indexOf(BODY) + BODY.length);
    for (const x of TEXT) assert.ok(body.includes(x), '본문');
    const otherDoc = (await engine.storage.listDocuments()).find((d) => d.title === '다른 작업')!.id;
    const other = await call(client, 'read_artifact', { document: otherDoc });
    const foreign = await call(client, 'read_artifact', { document: t.doc, artifact: other.artifacts[0].id });
    assert.deepEqual([foreign.ok, foreign.error], [false, 'TARGET_NOT_FOUND']);
  } finally {
    await client.close();
  }
});
