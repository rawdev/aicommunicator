// 화면 지우기와 되살리기(032 41절, rawdev 2026-11-30)의 끝에서 끝까지. 사람은 실제 호스트 API(POST instance-active)로, AI 는 MCP 의
// remove_instance 와 restore_instance 로(rawdev 2026-12-12) 지우고 되살린다. 지우기는 인스턴스 record 의 active 를 false 로 바꾸는 공통 revision 하나이고 그 화면의 record 는 지우지 않는다.
// 거절 일곱 가지(41.2절), 지운 화면에 쓰기 거절과 읽기(41.3절), 되돌리기가 지운 화면의 record 를 두는 것, 작업 파일, describe_document 의
// removed, 작업 묶음의 안내 파일(41.6절)을 본다. 두 번째 플러그인은 작업 파일과 그림을 내는 시험용 패키지(tests/fixtures/content-fixture.ts)다.
// 끝나지 않은 생성을 닫고 지우기(41.9절)는 SQLite 와 PostgreSQL(AIC_TEST_DSN 이 있을 때만, 새 aic_test_ schema 를 만들고 끝나면 지운다)에서 돈다.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_GUIDE } from '../../packages/core/src/mcp/tool-guide.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { OperationOk } from '@aic/protocol';
import {
  AI_ID,
  Auth,
  COMMON,
  Engine,
  exportWorkBundle,
  fixedConnections,
  Generations,
  HUMAN_ID,
  importStorage,
  Links,
  openStorage,
  Reads,
  REMOVE_REFUSALS,
  removeRefusal,
  Switches,
  type InstanceContent,
  type Storage,
} from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { GUIDE } from '../../packages/core/src/mcp/mcp.ts';
import { stopPngRenderer } from '../../packages/core/src/render/png.ts';
import { readZipEntry } from '../../packages/core/src/store/bundle.ts';
import { runner, story } from '../conformance/helpers.ts';
import { contentFixture } from '../fixtures/content-fixture.ts';
import { encodePng } from '../fixtures/image-encode.ts';
import { TEST_DSN, pgSchema, type TestSchema } from '../storage/pg-schema.ts';

process.env.AIC_NO_BROWSER = '1';

let storage: Storage;
let server: CoreServer;
let engine: Engine;
let aiKey: string;
let humanKey: string;
let dataDir: string;
let n = 0;
const rid = () => `ir-${(n += 1)}`;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-instance-remove-'));
  storage = await openStorage(`sqlite:${path.join(dataDir, 'aic.sqlite')}`);
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([story, contentFixture].map((p) => [p.manifest.id, p]));
  engine = new Engine(storage, runner, plugins);
  engine.connections = fixedConnections({ vendor: { transport: 'http', url: 'http://vendor.test/mcp', title: '기록 도구' } });
  server = await startCoreServer({ engine, auth, plugins, port: 0 });
});

after(async () => {
  await server.close();
  await storage.close();
  stopPngRenderer();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const ai = (doc: string) => ({ documentId: doc, participant: AI_ID, tool: { name: 'test-ai' } });
const human = (doc: string) => ({ documentId: doc, participant: HUMAN_ID });
const fetchApi = (p: string, body?: unknown, key = humanKey) =>
  fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const api = async (p: string, body?: unknown, key = humanKey) => (await fetchApi(p, body, key)).json();
const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;
/** 사람이 화면에서 지우거나(active false) 되살린다(true). 기준은 지금 마지막 revision 이다. */
const setActive = async (doc: string, instance: string, active: boolean) => api(`/api/documents/${doc}/instance-active`, { requestId: rid(), base: await latestOf(doc), instance, active });
/** 사람이 화면에서 바로 옮긴다. */
async function humanSwitch(doc: string, to: string) {
  const out = await api(`/api/documents/${doc}/switch`, { requestId: rid(), base: await latestOf(doc), to });
  assert.equal(out.switched, true, JSON.stringify(out));
  return out;
}
async function humanOp(doc: string, steps: unknown[]) {
  const out = await api(`/api/documents/${doc}/operations`, { requestId: rid(), base: await latestOf(doc), steps });
  assert.equal(out.ok, true, JSON.stringify(out));
  return out as OperationOk;
}
/** AI 의 갈래에 사람의 변경을 합친다(steps 를 비운 조작). */
async function aiMerge(doc: string) {
  const out = await engine.apply(ai(doc), { requestId: rid(), base: await latestOf(doc), steps: [] });
  assert.equal(out.ok, true, JSON.stringify(out));
}
async function work(title: string): Promise<string> {
  const made = await api('/api/documents', { title, plugin: 'aic.story' });
  assert.ok(made.documentId, JSON.stringify(made));
  return made.documentId as string;
}
async function addInstance(doc: string, input: { package?: string; title?: string; connection?: string }): Promise<string> {
  const out = (await engine.addInstance(ai(doc), { requestId: rid(), base: await latestOf(doc), ...input })) as OperationOk & { instance: string };
  assert.equal(out.ok, true, JSON.stringify(out));
  return out.instance;
}
const instanceContent = (doc: string, id: string) => storage.transaction(doc, async (tx) => (await engine.instanceRecord(tx, id))!.content as InstanceContent);
/** 그 인스턴스가 가진 공통의 record(인스턴스 record 를 뺀 것). */
const ownedBy = (doc: string, id: string) =>
  storage.transaction(doc, async (tx) => [...(await engine.history.commonState(tx)).values()].filter((r) => r.owner === id).map((r) => ({ id: r.id, type: r.type, content: r.content })));
const upload = async (doc: string, name: string, bytes: Buffer) => {
  const res = await fetch(`${server.url}/api/documents/${doc}/files?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/octet-stream' }, body: new Uint8Array(bytes) });
  const out = await res.json();
  assert.equal(out.ok, true, JSON.stringify(out));
  return out.file as { id: string };
};
/** 그 작업의 알림 연결에서 받은 글을 모은다. */
function events(doc: string) {
  const ctl = new AbortController();
  const got = { text: '' };
  const done = (async () => {
    const res = await fetch(`${server.url}/api/documents/${doc}/events`, { headers: { authorization: `Bearer ${humanKey}` }, signal: ctl.signal });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      got.text += dec.decode(value, { stream: true });
    }
  })().catch(() => undefined);
  return { got, stop: () => ctl.abort(), done };
}
const until = async (fn: () => boolean, what: string) => {
  for (let i = 0; i < 100; i += 1) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.fail(`기다리다 끝남: ${what}`);
};
async function connect() {
  const client = new Client({ name: 'instance-remove', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  return client;
}
type Item = { type: string; text?: string; data?: string };
const callItems = async (c: Client, tool: string, args: Record<string, unknown>) => ((await c.callTool({ name: tool, arguments: args })) as { content: Item[] }).content;
const callText = async (c: Client, tool: string, args: Record<string, unknown>) => (await callItems(c, tool, args))[0].text!;
const call = async (c: Client, tool: string, args: Record<string, unknown>) => JSON.parse(await callText(c, tool, args));

const INACTIVE = (id: string) => `Screen ${id} is a removed screen, so it cannot be edited. Bring it back with restore_instance only if the person wants it back`;

test('사람 키로 지우고 되살린다: 인스턴스 record 의 active 만 바꾸는 공통 revision 하나이고 그 화면의 record 는 남는다. AI 키는 403 이다', async () => {
  const doc = await work('지우기');
  const p2 = await addInstance(doc, { package: 'aic.fixture-content', title: '쪽지' });
  assert.equal(p2, 'p2');
  const pic = await upload(doc, 'blue.png', encodePng(20, 10, { color: [0, 0, 255, 255] }));
  // 사람이 p2 로 옮겨 쪽지를 쓰고(작업 파일을 가리키는 쪽지 포함) 다시 p1 으로 돌아온다. 그 사이 AI 가 합쳐 사람의 변경이 공통에 든다
  // 처음 쪽지는 플러그인이 인스턴스를 만들 때 넣은 것이다. 그것도 고쳐 두어 되돌리기가 있던 record 를 되돌리려 하는 경우도 본다
  const first = (await ownedBy(doc, 'p2')).find((r) => r.type === 'note')!.id;
  const beforeNotes = await latestOf(doc);
  await humanSwitch(doc, 'p2');
  const wrote = await humanOp(doc, [{ op: 'note.add', input: { text: pic.id } }, { op: 'note.add', input: { text: 'svg' } }, { op: 'note.update', input: { note: first, text: '고친 처음 쪽지' } }]);
  await aiMerge(doc);
  await humanSwitch(doc, 'p1');
  await humanOp(doc, [{ op: 'node.add', input: { name: '철수' } }]);
  await aiMerge(doc);
  const ownedBefore = await ownedBy(doc, 'p2');
  const noteTexts = (rows: Awaited<ReturnType<typeof ownedBy>>) => rows.filter((r) => r.type === 'note').map((r) => (r.content as { text: string }).text).sort();
  assert.deepEqual(noteTexts(ownedBefore), [pic.id, 'svg', '고친 처음 쪽지'].sort());

  const sse = events(doc);
  await until(() => sse.got.text.includes(': connected'), '알림 연결');
  const ai0 = await connect();
  const watchBefore = await api(`/api/documents/${doc}/watch-waiting`, undefined, aiKey);

  // AI 키는 서버가 403 으로 막는다. 아무것도 바뀌지 않는다
  const base = await latestOf(doc);
  const refused = await fetchApi(`/api/documents/${doc}/instance-active`, { requestId: rid(), base, instance: 'p2', active: false }, aiKey);
  assert.equal(refused.status, 403);
  assert.equal(await latestOf(doc), base);
  // AI 는 사람이 시켰거나 동의했을 때 MCP 의 도구로 한다(rawdev 2026-12-12)
  assert.ok(GUIDE.includes('- Remove or bring back a screen (remove_instance, restore_instance) only when the person asked or agreed. Only the person confirms new groups and moves screens to the archive work.'));

  // 사람 키로 지운다
  const removed = await setActive(doc, 'p2', false);
  assert.equal(removed.ok, true, JSON.stringify(removed));
  assert.equal(removed.summary, 'Screen removed: p2 "쪽지"');
  assert.equal(removed.instance, 'p2');
  const row = await storage.transaction(doc, async (tx) => ({ rev: await tx.revision(removed.revision), changes: await tx.changesOf(removed.revision) }));
  assert.equal(row.rev!.kind, 'instance');
  assert.equal(row.rev!.branch, COMMON);
  assert.deepEqual(row.rev!.cause, { deactivateInstance: { instance: 'p2' } });
  assert.deepEqual(row.changes.map((c) => [c.record, (c.before as InstanceContent).active, (c.after as InstanceContent).active]), [['p2', true, false]]);
  assert.equal((await instanceContent(doc, 'p2')).active, false);
  assert.deepEqual(await ownedBy(doc, 'p2'), ownedBefore, '그 화면의 record 는 지우지 않는다');
  // 이미 지운 화면을 다시 지우면 INVALID_INPUT 이다
  const again = await setActive(doc, 'p2', false);
  assert.deepEqual([again.ok, again.error], [false, 'INVALID_INPUT']);

  // 다른 화면은 보통의 revision 알림(종류 없는 알림)을 받아 목록을 다시 그린다. aic watch 는 이 알림에 깨지 않고 깨울 것도 늘지 않는다
  await until(() => sse.got.text.includes(`data: ${removed.revision}`), '지우기의 알림');
  const block = sse.got.text.split('\n\n').find((b) => b.includes(`data: ${removed.revision}`))!;
  assert.ok(!block.includes('event:'), block);
  const watchAfter = await api(`/api/documents/${doc}/watch-waiting`, undefined, aiKey);
  assert.deepEqual([watchAfter.pending, watchAfter.proposal, watchAfter.selection, watchAfter.start], [watchBefore.pending, null, null, watchBefore.start]);
  sse.stop();
  await sse.done;

  // describe_document 의 화면 목록은 활성 화면만이고 지운 화면은 수만 싣는다(032 43.5절 1번). archived: true 면 지운 화면을 싣는다. 쓰는 법(guides)에는
  // 지운 화면의 패키지가 없다
  const described = await call(ai0, 'describe_document', { document: doc });
  // 목록이 활성 화면만이라 active 는 싣지 않는다(2026-12-10)
  assert.deepEqual(described.instances.map((i: { id: string; active?: boolean; removed?: boolean }) => [i.id, i.active, i.removed]), [['p1', undefined, undefined]]);
  assert.equal(described.archivedCount, 1);
  assert.deepEqual((await call(ai0, 'describe_document', { document: doc, archived: true })).archived, [{ id: 'p2', title: '쪽지', package: 'aic.fixture-content', group: null }]);
  assert.deepEqual(described.guides.map((g: { package: string }) => g.package), ['aic.story']);
  // AI 는 read_changes 로 지운 것을 안다
  assert.match(await callText(ai0, 'read_changes', { document: doc, since: base }), /Screen removed: p2 "쪽지"/);

  // 지운 화면에 쓰기는 instance_inactive 다. 조작, 생성, 옮기기(AI 의 제안과 사람의 바로 옮기기)
  const latest = await latestOf(doc);
  const op = await call(ai0, 'apply_operation', { document: doc, request_id: rid(), base_revision: latest, instance: 'p2', steps: [{ op: 'note.add', input: { text: '더' } }] });
  assert.deepEqual([op.ok, op.error, op.reason, op.summary], [false, 'INVALID_STATE', 'instance_inactive', INACTIVE('p2')]);
  const gen = await call(ai0, 'begin_generation', { document: doc, request_id: rid(), base_revision: latest, instance: 'p2' });
  assert.deepEqual([gen.ok, gen.error, gen.reason, gen.summary], [false, 'INVALID_STATE', 'instance_inactive', INACTIVE('p2')]);
  const proposed = await call(ai0, 'propose_switch', { document: doc, request_id: rid(), base_revision: latest, to: 'p2' });
  assert.deepEqual([proposed.ok, proposed.reason, proposed.summary], [false, 'instance_inactive', INACTIVE('p2')]);
  const moved = await api(`/api/documents/${doc}/switch`, { requestId: rid(), base: latest, to: 'p2' });
  assert.deepEqual([moved.ok, moved.reason], [false, 'instance_inactive']);
  assert.equal(await latestOf(doc), latest, '거절한 요청은 아무것도 바꾸지 않았다');

  // 읽기는 된다. 줄에 지운 화면이라고 적는다
  const read = await callText(ai0, 'read_concept', { document: doc, instance: 'p2' });
  assert.match(read, /screen p2 \(쪽지 [\d.]+\), removed screen, base revision/);
  assert.ok(read.includes('Screen p2 is a removed screen and can only be read. Bring it back with restore_instance only if the person wants it back'), read);
  assert.ok(read.includes('svg'), read);
  const image = await callItems(ai0, 'read_image', { document: doc, instance: 'p2' });
  assert.deepEqual(image.map((i) => i.type), ['image', 'text']);
  assert.match(image[1].text!, /^Picture: work [^,]+, screen p2 \(aic\.fixture-content, removed screen\)/);
  assert.ok(image[1].text!.includes('Screen p2 is a removed screen'), image[1].text);
  const content = await callItems(ai0, 'read_content', { document: doc, instance: 'p2' });
  assert.match(content[0].text!, /^Content: work [^,]+, screen p2 \(aic\.fixture-content, removed screen\)/);
  // read_history 는 그때 고치던 화면이 지금 지운 화면이어도 읽는다
  const history = await call(ai0, 'read_history', { document: doc, at: wrote.revision });
  assert.equal(history.instance, 'p2');
  assert.equal(history.removed, true);
  assert.ok(history.state.startsWith('Screen p2 is a removed screen'), history.state);
  assert.ok(history.state.includes(pic.id), history.state);
  // 화면의 [보기] 가 읽는 것(그 인스턴스의 화면 주소와 개념)
  const screen = await api(`/api/documents/${doc}/screen?instance=p2`);
  assert.deepEqual([screen.ok, screen.instance, screen.package], [true, 'p2', 'aic.fixture-content']);
  const concept = await api(`/api/documents/${doc}/concept?instance=p2`);
  assert.equal(concept.ok, true, JSON.stringify(concept));
  assert.equal(concept.instance, 'p2');

  // 지운 뒤에도 그 화면의 record 가 쓰는 작업 파일은 쓰는 파일이고 지울지 묻지 않는다
  const files = (await api(`/api/documents/${doc}/files`)).files as Array<{ id: string; inUse: boolean; ask: boolean }>;
  assert.deepEqual(files.map((f) => [f.id, f.inUse, f.ask]), [[pic.id, true, false]]);

  // 작업 묶음의 안내 파일은 활성 화면의 플러그인만 적고 지운 화면의 수를 한 줄로 적는다. 가져온 쪽에서도 지운 화면이다
  const bundle = path.join(dataDir, 'removed.zip');
  await exportWorkBundle(storage, doc, bundle);
  const guide = (await readZipEntry(bundle, 'README.txt')).toString('utf8');
  assert.ok(guide.includes('- 지운 화면 1개. 작업 안에 그대로 있어 AIC 에서 되살릴 수 있습니다.'), guide);
  assert.ok(guide.includes('- Removed screens: 1. They are still in the work and can be restored in AIC.'), guide);
  assert.ok(!guide.includes('aic.fixture-content'), '지운 화면의 플러그인은 목록에 없다');
  assert.ok(guide.includes(`    aic.story ${story.manifest.version}`), guide);
  const target = await openStorage(`sqlite:${path.join(dataDir, 'imported.sqlite')}`);
  try {
    const imported = await importStorage(target, bundle);
    const id = imported.works[0].id;
    const there = await target.transaction(id, async (tx) => (await tx.commonRecordsOfType('instance')).map((r) => [r.id, (r.content as InstanceContent).active]));
    assert.deepEqual(there, [['p1', true], ['p2', false]]);
  } finally {
    await target.close();
  }

  // 되돌리기는 지운 화면의 record 를 지금 그대로 두고 요약에 적는다. 다른 화면의 record 는 되돌린다
  const restored = await api(`/api/documents/${doc}/restore`, { requestId: rid(), base: await latestOf(doc), to: beforeNotes });
  assert.equal(restored.ok, true, JSON.stringify(restored));
  assert.ok(restored.summary.includes('The records of removed screens p2 were not restored'), restored.summary);
  const restoreChanges = await storage.transaction(doc, (tx) => tx.changesOf(restored.revision));
  assert.ok(restoreChanges.length > 0 && restoreChanges.every((c) => c.owner !== 'p2'), JSON.stringify(restoreChanges));
  assert.ok(restoreChanges.some((c) => c.after === null && (c.before as { name?: string }).name === '철수'), 'p1 의 철수는 되돌렸다');
  await aiMerge(doc);
  assert.deepEqual(await ownedBy(doc, 'p2'), ownedBefore);

  // 되살리기에는 그 화면의 플러그인이 코어에 있어야 한다. 없으면 INCOMPATIBLE_VERSION 이다
  const without = new Engine(storage, runner, new Map([[story.manifest.id, story]]));
  const missing = await without.setInstanceActive(human(doc), { requestId: rid(), base: await latestOf(doc), instance: 'p2', active: true });
  assert.deepEqual([missing.ok, !missing.ok && missing.error], [false, 'INCOMPATIBLE_VERSION']);
  // 되살린다. 지우기 전과 같은 화면이 돌아오고 다시 옮길 수 있다
  const back = await setActive(doc, 'p2', true);
  assert.equal(back.ok, true, JSON.stringify(back));
  assert.equal(back.summary, 'Screen restored: p2 "쪽지"');
  assert.deepEqual((await storage.transaction(doc, (tx) => tx.revision(back.revision)))!.cause, { activateInstance: { instance: 'p2' } });
  assert.equal((await instanceContent(doc, 'p2')).active, true);
  assert.deepEqual(await ownedBy(doc, 'p2'), ownedBefore);
  const after = await call(ai0, 'describe_document', { document: doc });
  assert.deepEqual(after.instances.map((i: { id: string; removed?: boolean }) => [i.id, i.removed]), [['p1', undefined], ['p2', undefined]]);
  const notAgain = await setActive(doc, 'p2', true);
  assert.deepEqual([notAgain.ok, notAgain.error], [false, 'INVALID_INPUT']);
  await humanSwitch(doc, 'p2');
  await ai0.close();
});

// AI 의 지우기와 되살리기(rawdev 2026-12-12). 사람이 시키거나 동의했을 때 MCP 도구 remove_instance 와 restore_instance 로 한다
test('AI 가 MCP 로 화면 하나와 여럿을 지우고 되살린다. 내용은 그대로이고 다시 고칠 수 있다. 사람이 지운 것은 AI 가, AI 가 지운 것은 사람이 되살린다. 같은 request_id 는 다시 하지 않는다', async () => {
  const doc = await work('AI 의 지우기');
  const p2 = await addInstance(doc, { package: 'aic.fixture-content', title: '쪽지' });
  const p3 = await addInstance(doc, { package: 'aic.story', title: '셋' });
  const client = await connect();
  try {
    const remove = async (instances: string[], more: Record<string, unknown> = {}) => call(client, 'remove_instance', { document: doc, request_id: rid(), base_revision: await latestOf(doc), instances, ...more });
    const restore = async (instance: string, more: Record<string, unknown> = {}) => call(client, 'restore_instance', { document: doc, request_id: rid(), base_revision: await latestOf(doc), instance, ...more });
    const tools = (await client.listTools()).tools;
    const said = (name: string) => tools.find((t) => t.name === name)!.description!;
    // 사람이 시킬 때만이라는 규칙은 설명에 짧게 남고, 온전한 글은 read_tool_guide 의 절에 있다(rawdev 2026-12-19)
    assert.match(said('remove_instance'), /Only when the person asked or agreed\./);
    assert.match(said('restore_instance'), /Only when the person asked or agreed, not to get past a refusal\./);
    assert.match(TOOL_GUIDE.remove_instance, /Use it only when the person asked to remove them or agreed to it\. .*restore_instance/);
    assert.match(TOOL_GUIDE.restore_instance, /Use it only when the person asked for it or agreed to it, not to get past a refusal\. .*This is not the restore tool/);

    const note = await call(client, 'apply_operation', { document: doc, request_id: rid(), base_revision: await latestOf(doc), instance: p2, steps: [{ op: 'note.add', as: '$n', input: { text: 'AI 의 쪽지' } }], done: true });
    assert.equal(note.ok, true, JSON.stringify(note));
    // AI 가 방금 고쳐 아직 공통에 들지 않은 화면도 바로 지운다. 지우기가 그 변경을 먼저 합치므로 되살리면 그 내용이 있고, 사람의 다음 요청도 된다
    const early = await remove([p2]);
    assert.equal(early.ok, true, JSON.stringify(early));
    assert.ok((await ownedBy(doc, p2)).some((r) => (r.content as { text?: string }).text === 'AI 의 쪽지'));
    await humanOp(doc, [{ op: 'node.add', input: { name: '민수' } }]);
    assert.equal((await restore(p2)).ok, true);
    await humanOp(doc, [{ op: 'node.add', input: { name: '영희' } }]);
    const owned2 = await ownedBy(doc, p2);
    const owned3 = await ownedBy(doc, p3);

    // 하나를 지운다. 공통 revision 하나이고 참여자는 AI 다. 편집 화면은 그대로다
    const base = await latestOf(doc);
    const args = { document: doc, request_id: rid(), base_revision: base, instances: [p2] };
    const one = await call(client, 'remove_instance', args);
    assert.equal(one.ok, true, JSON.stringify(one));
    assert.deepEqual([one.summary, one.instances], [`Screens removed: ${p2} "쪽지"`, [p2]]);
    const row = await storage.transaction(doc, async (tx) => ({ rev: (await tx.revision(one.revision))!, changes: await tx.changesOf(one.revision) }));
    assert.deepEqual([row.rev.kind, row.rev.branch, row.rev.participant], ['instance', COMMON, AI_ID]);
    assert.deepEqual(row.rev.cause, { deactivateInstances: { instances: [p2] } });
    assert.deepEqual(row.changes.map((c) => [c.record, (c.after as InstanceContent).active]), [[p2, false]]);
    assert.deepEqual(await ownedBy(doc, p2), owned2, '그 화면의 record 는 지우지 않는다');
    assert.equal((await api(`/api/documents/${doc}/instances`)).editing.id, 'p1');
    // 같은 request_id 는 앞의 답을 돌려주고 다시 지우지 않는다. 새 요청으로 다시 지우면 거절이다
    const replay = await call(client, 'remove_instance', args);
    assert.deepEqual([replay.ok, replay.revision, await latestOf(doc)], [true, one.revision, one.revision]);
    const twice = await remove([p2]);
    assert.deepEqual([twice.ok, twice.error], [false, 'INVALID_INPUT']);
    // 화면이 읽는 변경 목록에는 참여자가 AI 이고 화면이 자기 언어로 만들 값이 있다
    const listed = (await api(`/api/documents/${doc}/changes?since=${base}`)).newChanges as Array<{ revision: string; participant: string; about?: unknown }>;
    const mine = listed.find((c) => c.revision === one.revision)!;
    assert.deepEqual([mine.participant, mine.about], [AI_ID, { kind: 'removeInstances', instances: [{ instance: p2, title: '쪽지' }], closedGenerations: 0 }]);

    // AI 가 지운 화면을 AI 가 되살린다. 내용이 그대로이고 다시 고칠 수 있다
    const refused = await call(client, 'apply_operation', { document: doc, request_id: rid(), base_revision: await latestOf(doc), instance: p2, steps: [{ op: 'note.add', input: { text: '더' } }] });
    assert.deepEqual([refused.ok, refused.reason, refused.summary], [false, 'instance_inactive', INACTIVE(p2)]);
    const backArgs = { document: doc, request_id: rid(), base_revision: await latestOf(doc), instance: p2 };
    const back = await call(client, 'restore_instance', backArgs);
    assert.equal(back.ok, true, JSON.stringify(back));
    assert.deepEqual([back.summary, back.instance], [`Screen restored: ${p2} "쪽지"`, p2]);
    const backRow = (await storage.transaction(doc, (tx) => tx.revision(back.revision)))!;
    assert.deepEqual([backRow.participant, backRow.cause], [AI_ID, { activateInstance: { instance: p2 } }]);
    assert.deepEqual(await ownedBy(doc, p2), owned2);
    const again = await call(client, 'restore_instance', backArgs);
    assert.deepEqual([again.ok, again.revision, await latestOf(doc)], [true, back.revision, back.revision]);
    const notRemoved = await restore(p2);
    assert.deepEqual([notRemoved.ok, notRemoved.error, notRemoved.summary], [false, 'INVALID_INPUT', `Screen ${p2} is not a removed screen`]);
    const edited = await call(client, 'apply_operation', { document: doc, request_id: rid(), base_revision: await latestOf(doc), instance: p2, steps: [{ op: 'note.update', input: { note: note.ids.$n, text: '되살린 뒤' } }], done: true });
    assert.equal(edited.ok, true, JSON.stringify(edited));

    // 여럿을 revision 하나로 지운다. 사람이 하나를, AI 가 하나를 되살린다. AI 가 고친 것이 공통에 들지 않았어도 사람의 지우기는 된다
    assert.equal((await setActive(doc, p2, false)).ok, true);
    assert.equal((await restore(p2)).ok, true);
    const before2 = await ownedBy(doc, p2);
    const both = await remove([p2, p3]);
    assert.equal(both.ok, true, JSON.stringify(both));
    assert.equal(both.summary, `Screens removed: ${p2} "쪽지", ${p3} "셋"`);
    const archived = (await call(client, 'describe_document', { document: doc, archived: true })) as { archived: Array<{ id: string }>; screensText: string };
    assert.deepEqual(archived.archived.map((i) => i.id), [p2, p3]);
    assert.ok(archived.screensText.includes('Archived screens (removed, read only until restored with restore_instance)'), archived.screensText);
    assert.equal((await setActive(doc, p2, true)).ok, true);
    assert.deepEqual(await ownedBy(doc, p2), before2);
    assert.equal((await restore(p3)).ok, true);
    assert.deepEqual(await ownedBy(doc, p3), owned3);
    // 사람이 지운 화면도 AI 가 되살린다
    assert.equal((await setActive(doc, p3, false)).ok, true);
    const theirs = await restore(p3);
    assert.equal(theirs.ok, true, JSON.stringify(theirs));
    assert.deepEqual(await ownedBy(doc, p3), owned3);

    // 호스트 API 는 AI 키를 지우기에도 되살리기에도 403 으로 막는다
    assert.equal((await remove([p3])).ok, true);
    const now = await latestOf(doc);
    for (const body of [{ instance: p2, active: false }, { instances: [p2], active: false }, { instance: p3, active: true }]) {
      assert.equal((await fetchApi(`/api/documents/${doc}/instance-active`, { requestId: rid(), base: now, ...body }, aiKey)).status, 403);
    }
    // 그 화면의 플러그인이 없는 코어는 되살리지 않는다
    const auth = new Auth(storage);
    const plugins = new Map([[story.manifest.id, story]]);
    const bare = await startCoreServer({ engine: new Engine(storage, runner, plugins), auth, plugins, port: 0 });
    const other = new Client({ name: 'instance-remove-bare', version: '1.0' });
    try {
      assert.equal((await setActive(doc, p2, false)).ok, true);
      await other.connect(new StreamableHTTPClientTransport(new URL(`${bare.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
      const last = await latestOf(doc);
      const missing = await call(other, 'restore_instance', { document: doc, request_id: rid(), base_revision: last, instance: p2 });
      assert.deepEqual([missing.ok, missing.error], [false, 'INCOMPATIBLE_VERSION'], JSON.stringify(missing));
      assert.equal(await latestOf(doc), last);
    } finally {
      await other.close();
      await bare.close();
    }
    // 보관 작업으로 옮긴 화면은 지우지도 되살리지도 않는다
    const moved = await api(`/api/documents/${doc}/archive`, { requestId: rid(), base: await latestOf(doc), instances: [p3], moveId: 'ai-mv' });
    assert.equal(moved.ok, true, JSON.stringify(moved));
    const end = await latestOf(doc);
    for (const r of [await restore(p3), await remove([p3])]) assert.deepEqual([r.ok, r.reason], [false, 'moved'], JSON.stringify(r));
    assert.equal((await restore('p99')).error, 'TARGET_NOT_FOUND');
    assert.equal(await latestOf(doc), end, '거절은 아무것도 바꾸지 않았다');
  } finally {
    await client.close();
  }
});

test('플러그인을 이 컴퓨터에서 뺀 화면도 지운다: AI 의 변경이 아직 공통에 없어도 사람과 AI 가 지우고, 내용은 남으며, 그 뒤 다른 화면을 고칠 수 있다(2026-12-25)', async () => {
  const bare = new Engine(storage, runner, new Map([[story.manifest.id, story]]));
  const request = async (doc: string) => ({ requestId: rid(), base: await latestOf(doc) });
  const ways: Array<[string, (doc: string) => Promise<{ ok: boolean }>]> = [
    ['사람이 하나', async (doc) => bare.setInstanceActive(human(doc), { ...(await request(doc)), instance: 'p2', active: false })],
    ['사람이 여럿', async (doc) => bare.deactivateInstances(human(doc), { ...(await request(doc)), instances: ['p2'] })],
    ['AI', async (doc) => bare.deactivateInstances(ai(doc), { ...(await request(doc)), instances: ['p2'] })],
  ];
  for (const [who, remove] of ways) {
    const doc = await work(`플러그인 없는 화면 ${who}`);
    assert.equal(await addInstance(doc, { package: contentFixture.manifest.id, title: '쪽지' }), 'p2');
    const note = await engine.apply(ai(doc), { ...(await request(doc)), instance: 'p2', steps: [{ op: 'note.add', input: { text: 'AI 의 쪽지' } }] });
    assert.equal(note.ok, true, JSON.stringify(note));
    const edit = async () => bare.apply(human(doc), { ...(await request(doc)), steps: [{ op: 'node.add', input: { name: '영희', kind: 'character' } }] });
    // 지우기 전에는 AI 의 변경을 들일 플러그인이 없어 사람의 요청이 거절된다
    const blocked = await edit();
    assert.deepEqual([blocked.ok, !blocked.ok && blocked.error], [false, 'INCOMPATIBLE_VERSION'], who);
    // "열리지 않는 작업" 에는 지우기 전에만 나온다
    const unopenable = async () => (await bare.unopenableInstances()).filter((u) => u.document === doc).map((u) => u.instance);
    assert.deepEqual(await unopenable(), ['p2'], who);
    const out = await remove(doc);
    assert.equal(out.ok, true, `${who}: ${JSON.stringify(out)}`);
    assert.deepEqual(await unopenable(), [], who);
    assert.equal((await instanceContent(doc, 'p2')).active, false, who);
    assert.deepEqual((await ownedBy(doc, 'p2')).map((r) => (r.content as { text: string }).text), ['처음 쪽지', 'AI 의 쪽지'], who);
    const after = await edit();
    assert.equal(after.ok, true, `${who}: ${JSON.stringify(after)}`);
    // 플러그인이 있는 코어에서는 되살아난다
    assert.equal((await setActive(doc, 'p2', true)).ok, true, who);
  }
});

test('AI 의 remove_instance 도 사람과 같은 까닭으로 거절하고 아무것도 바꾸지 않는다: 남은 화면, 지금 고치는 화면, 기준 뒤의 사람 변경, 끝나지 않은 생성. close_generations 면 닫고 지운다', async () => {
  const doc = await work('AI 의 거절');
  const client = await connect();
  try {
    const refused = async (instances: string[], want: Array<[string, string]>, base?: string) => {
      const before = await latestOf(doc);
      const r = await call(client, 'remove_instance', { document: doc, request_id: rid(), base_revision: base ?? before, instances });
      assert.deepEqual([r.ok, r.error, r.reason], [false, 'INVALID_STATE', 'instances_refused'], JSON.stringify(r));
      assert.deepEqual(r.details.refused.map((x: { instance: string; reason: string }) => [x.instance, x.reason]), want);
      assert.equal(await latestOf(doc), before, '거절은 아무것도 바꾸지 않았다');
      for (const id of instances) assert.equal((await instanceContent(doc, id)).active, true);
      return r;
    };
    await refused(['p1'], [['p1', 'last_instance']]);
    const p2 = await addInstance(doc, { package: 'aic.story', title: '둘' });
    const p3 = await addInstance(doc, { package: 'aic.story', title: '셋' });
    // 하나라도 걸리면 걸리지 않은 화면도 지우지 않는다
    await refused(['p1', p3], [['p1', 'editing_instance']]);

    // 사람이 p2 에 쓰고 p1 로 돌아온 뒤, 보기에서 p2 의 변경을 되돌린다. 기준이 그 앞이면 합치지 않은 변경이라 거절한다
    await humanSwitch(doc, p2);
    const scene = (await humanOp(doc, [{ op: 'row.add', as: '$s', input: { list: 'scene', lines: ['장면'] } }])).ids.$s;
    await humanOp(doc, [{ op: 'row.add', input: { list: 'scene', lines: ['되돌릴 장면'] } }]);
    await aiMerge(doc);
    await humanSwitch(doc, 'p1');
    const base = await latestOf(doc);
    const undone = await api(`/api/documents/${doc}/undo`, { requestId: rid(), base, instance: p2 });
    assert.equal(undone.ok, true, JSON.stringify(undone));
    await refused([p2], [[p2, 'pending_changes']], base);

    // 끝나지 않은 생성. 목록을 함께 준다. close_generations 면 닫고 지우고, 닫힌 생성은 되살려도 끝내지 못한다
    const gen = await new Generations(engine, new Reads(engine)).begin(ai(doc), { requestId: rid(), base: await latestOf(doc), scope: null, medium: 'text', instance: p2 });
    assert.ok(gen.ok, JSON.stringify(gen));
    const status = () => storage.transaction(doc, async (tx) => (await tx.generation(gen.generation))?.status);
    const open = await refused([p2, p3], [[p2, 'generation_open']]);
    assert.deepEqual(open.details.refused[0].openGenerations.map((g: { id: string }) => g.id), [gen.generation]);
    assert.equal(await status(), 'open');
    const closed = await call(client, 'remove_instance', { document: doc, request_id: rid(), base_revision: await latestOf(doc), instances: [p2], close_generations: true });
    assert.equal(closed.ok, true, JSON.stringify(closed));
    assert.equal(closed.summary, `Screens removed: ${p2} "둘". Closed 1 unfinished generations`);
    assert.equal(await status(), 'closed');
    const back = await call(client, 'restore_instance', { document: doc, request_id: rid(), base_revision: closed.revision, instance: p2 });
    assert.equal(back.ok, true, JSON.stringify(back));
    const fin = await call(client, 'finish_generation', { document: doc, generation: gen.generation, body: `<<${scene}>>\n글` });
    assert.deepEqual([fin.ok, fin.reason], [false, 'generation_closed']);
  } finally {
    await client.close();
  }
});

test('지우지 않는 경우 일곱 가지(032 41.2절): 남은 화면, 지금 고치는 화면, 합치지 않은 변경, 부딪힘, 옮기기 제안, 생성, 외부 연결의 실행. 까닭이 풀리면 지운다', async () => {
  const doc = await work('지우지 않는 경우');
  // count 는 generation_open 의 글에 들어가는 끝나지 않은 생성의 수다
  const refusedWith = async (instance: string, reason: keyof typeof REMOVE_REFUSALS, count = 0) => {
    const before = await latestOf(doc);
    const r = await setActive(doc, instance, false);
    assert.deepEqual([r.ok, r.error, r.reason, r.summary], [false, 'INVALID_STATE', reason, removeRefusal(reason, count)]);
    assert.equal(await latestOf(doc), before, `${reason} 거절은 아무것도 바꾸지 않았다`);
    assert.equal((await instanceContent(doc, instance)).active, true);
  };
  // 1. 화면이 하나뿐이다(그것이 지금 고치는 화면이기도 하다)
  await refusedWith('p1', 'last_instance');
  const p2 = await addInstance(doc, { package: 'aic.story', title: '둘째' });
  const p3 = await addInstance(doc, { connection: 'vendor' });
  assert.deepEqual([p2, p3], ['p2', 'p3']);
  // 2. 지금 고치는 화면이다. 저절로 옮기지 않는다
  await refusedWith('p1', 'editing_instance');
  assert.equal((await api(`/api/documents/${doc}/instances`)).editing.id, 'p1');

  // 3. 사람이 p2 에서 고친 것이 아직 공통에 들지 않았다(사람의 변경은 AI 의 다음 요청에서 든다)
  await humanSwitch(doc, 'p2');
  const scene = await humanOp(doc, [{ op: 'row.add', as: '$s', input: { list: 'scene', lines: ['장면 1'] } }]);
  await humanSwitch(doc, 'p1');
  await refusedWith('p2', 'pending_changes');
  await aiMerge(doc);

  // 4. 풀리지 않은 부딪힘이 있다. 같은 메모를 AI 와 사람이 따로 고쳤다
  const m = await engine.apply(ai(doc), { requestId: rid(), base: await latestOf(doc), steps: [{ op: 'core.memo.add', as: '$m', input: { text: '처음' } }] });
  assert.equal(m.ok, true, JSON.stringify(m));
  const memo = (m as OperationOk).ids.$m;
  const h1 = await api(`/api/documents/${doc}/operations`, { requestId: rid(), base: (m as OperationOk).revision, steps: [{ op: 'core.memo.update', input: { memo, text: '사람' } }] });
  assert.equal(h1.ok, true, JSON.stringify(h1));
  const a2 = await engine.apply(ai(doc), { requestId: rid(), base: (m as OperationOk).revision, steps: [{ op: 'core.memo.update', input: { memo, text: 'AI' } }] });
  assert.equal(a2.ok, true, JSON.stringify(a2));
  const a3 = (await engine.apply(ai(doc), { requestId: rid(), base: await latestOf(doc), steps: [] })) as OperationOk;
  const conflict = a3.conflicts.find((c) => c.record === memo);
  assert.ok(conflict, JSON.stringify(a3));
  await refusedWith('p2', 'open_conflicts');
  const resolved = await engine.apply(ai(doc), { requestId: rid(), base: await latestOf(doc), steps: [], resolves: [conflict.id], take: 'theirs' });
  assert.equal(resolved.ok, true, JSON.stringify(resolved));

  // 5. 이 화면으로 옮기자는 제안이 열려 있다(커서를 끈 코어에서 AI 의 제안은 사람의 동의를 기다린다)
  const sw = new Switches(engine);
  const proposal = await sw.propose(ai(doc), { requestId: rid(), base: await latestOf(doc), to: 'p2' });
  assert.ok(proposal.ok && !proposal.switched, JSON.stringify(proposal));
  await refusedWith('p2', 'switch_pending');
  const declined = await api(`/api/documents/${doc}/switch`, { requestId: rid(), base: await latestOf(doc), proposal: proposal.proposal.id, action: 'decline' });
  assert.equal(declined.ok, true, JSON.stringify(declined));

  // 6. AI 가 이 화면에서 시작한 생성이 끝나지 않았다
  const gens = new Generations(engine, new Reads(engine));
  const g = await gens.begin(ai(doc), { requestId: rid(), base: await latestOf(doc), scope: null, medium: 'text', instance: 'p2' });
  assert.ok(g.ok, JSON.stringify(g));
  await refusedWith('p2', 'generation_open', 1);
  const finished = await gens.finish(ai(doc), { generation: g.generation, body: `<<${scene.ids.$s}>>\n영희가 온다` });
  assert.ok(finished.ok, JSON.stringify(finished));

  // 7. 외부 연결 화면이고 보낸 요청이 아직 끝나지 않았다(requested, accepted, running, unknown)
  const T0 = new Date().toISOString();
  const tr = {
    id: 'tr-x', instance: p3, representation: null, kind: 'send' as const, artifact: finished.ok ? finished.artifact : '', generation: g.generation, bundle: 'b'.repeat(64), format: 'aic-text/1',
    includeMaterial: false, instructions: null, label: null, unconfirmed: false, participant: AI_ID, aiRequestId: 'q1', aiRequestHash: 'h'.repeat(64), vendorRequestId: 'v-q1',
    vendorRequest: 'r'.repeat(64), protocol: 'aic-link/0.1', apply: null, remove: null, expectedVersion: null, conditional: null, status: 'requested' as const,
    reason: null, resultVersion: null, job: null, response: null, createdAt: T0, updatedAt: T0, binding: null,
  };
  await storage.transaction(doc, (tx) => tx.insertTransmission(tr, { reason: null, results: null, version: null, ord: 1, at: T0 }));
  for (const status of ['requested', 'accepted', 'running', 'unknown'] as const) {
    await storage.transaction(doc, (tx) => tx.updateTransmission({ ...tr, status }, { reason: null, results: null, version: null, ord: 2, at: T0 }));
    await refusedWith(p3, 'transmission_running');
  }
  await storage.transaction(doc, (tx) => tx.updateTransmission({ ...tr, status: 'done' }, { reason: null, results: null, version: null, ord: 3, at: T0 }));

  // 까닭이 모두 풀렸으므로 지운다. 화면이 하나 남으면 그것을 지우려 할 때 남은 화면의 거절이다
  for (const id of [p3, p2]) {
    const r = await setActive(doc, id, false);
    assert.equal(r.ok, true, JSON.stringify(r));
  }
  await refusedWith('p1', 'last_instance');
  // 지운 외부 연결 화면에는 연결의 요청(설명 다시 읽기)도 보내지 않는다. 옮기라고 하지 않는다. 연결은 부르지 않는다
  const links = new Links(engine, { transports: () => assert.fail('지운 화면의 연결을 불렀다') });
  const refresh = await links.readLink(ai(doc), { instance: p3, refresh: true });
  assert.deepEqual([refresh.ok, !refresh.ok && refresh.reason, !refresh.ok && refresh.summary], [false, 'instance_inactive', INACTIVE(p3)]);
  // 저장한 기록은 읽힌다
  const stored = await links.readLink(ai(doc), { instance: p3 });
  assert.equal(stored.ok, true, JSON.stringify(stored));
  await links.close();
});

// 끝나지 않은 생성을 닫고 지운다(032 41.9절). 같은 시험을 SQLite 와 PostgreSQL 에서 돈다
let pg: TestSchema | null = null;
const targets = [
  { name: 'SQLite', dsn: async () => `sqlite:${path.join(dataDir, 'close-generations.sqlite')}` },
  {
    name: 'PostgreSQL',
    dsn: async () => {
      pg = await pgSchema();
      return pg.dsn;
    },
    ...(TEST_DSN ? {} : { skip: 'AIC_TEST_DSN 이 없다' }),
  },
];

for (const target of targets) {
  describe(`끝나지 않은 생성을 닫고 지운다(032 41.9절): ${target.name}`, { skip: 'skip' in target ? target.skip : undefined }, () => {
    let st: Storage;
    let eng: Engine;
    let srv: CoreServer;
    let human: string;
    let aiK: string;
    before(async () => {
      st = await openStorage(await target.dsn());
      const auth = new Auth(st);
      await auth.ensureDefaults();
      aiK = await auth.issue(AI_ID);
      human = await auth.issue(HUMAN_ID);
      const plugins = new Map([[story.manifest.id, story]]);
      eng = new Engine(st, runner, plugins);
      eng.connections = fixedConnections({ vendor: { transport: 'http', url: 'http://vendor.test/mcp', title: '기록 도구' } });
      srv = await startCoreServer({ engine: eng, auth, plugins, port: 0 });
    });
    after(async () => {
      await srv?.close();
      await st?.close();
      if (target.name === 'PostgreSQL') await pg?.drop();
    });

    const post = (p: string, body: unknown, key = human) => fetch(`${srv.url}${p}`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const latest = async (doc: string) => (await (await fetch(`${srv.url}/api/documents/${doc}/waiting`, { headers: { authorization: `Bearer ${human}` } })).json()).latest as string;
    /** 사람이 화면에서 지운다. close 를 주면 본문의 closeGenerations 로 싣는다. */
    const remove = async (doc: string, instance: string, close?: unknown) =>
      (await post(`/api/documents/${doc}/instance-active`, { requestId: rid(), base: await latest(doc), instance, active: false, ...(close === undefined ? {} : { closeGenerations: close }) })).json();
    const restore = async (doc: string, instance: string) => (await post(`/api/documents/${doc}/instance-active`, { requestId: rid(), base: await latest(doc), instance, active: true })).json();
    const op = async (doc: string, steps: unknown[]) => {
      const out = await (await post(`/api/documents/${doc}/operations`, { requestId: rid(), base: await latest(doc), steps })).json();
      assert.equal(out.ok, true, JSON.stringify(out));
      return out as OperationOk;
    };
    const moveTo = async (doc: string, to: string) => {
      const out = await (await post(`/api/documents/${doc}/switch`, { requestId: rid(), base: await latest(doc), to })).json();
      assert.equal(out.switched, true, JSON.stringify(out));
    };
    const merge = async (doc: string) => {
      const out = await eng.apply(ai(doc), { requestId: rid(), base: await latest(doc), steps: [] });
      assert.equal(out.ok, true, JSON.stringify(out));
    };
    // 한 저장 작업의 연결에 질의를 겹쳐 보내지 않도록 차례로 읽는다(PostgreSQL)
    const statuses = (doc: string, ids: string[]) =>
      st.transaction(doc, async (tx) => {
        const out: Array<string | undefined> = [];
        for (const id of ids) out.push((await tx.generation(id))?.status);
        return out;
      });

    test('열린 생성이 있으면 closeGenerations 없이 거절하고 목록을 싣는다. true 이면 같은 저장 작업에서 닫고 지운다. 닫힌 생성은 끝내지 못하고 되살려도 닫힌 채다', async () => {
      const made = await (await post('/api/documents', { title: '생성 닫기', plugin: 'aic.story' })).json();
      const doc = made.documentId as string;
      assert.ok(doc, JSON.stringify(made));
      // p1 과 p2(둘 다 aic.story)에 장면을 하나씩 쓰고 AI 가 합친다
      await op(doc, [{ op: 'row.add', input: { list: 'scene', lines: ['처음 화면의 장면'] } }]);
      await merge(doc);
      const added = (await eng.addInstance(ai(doc), { requestId: rid(), base: await latest(doc), package: 'aic.story', title: '둘째' })) as OperationOk & { instance: string };
      assert.equal(added.ok, true, JSON.stringify(added));
      const p2 = added.instance;
      await moveTo(doc, p2);
      const scene = (await op(doc, [{ op: 'row.add', as: '$s', input: { list: 'scene', lines: ['둘째 화면의 장면'] } }])).ids.$s;
      await moveTo(doc, 'p1');
      await merge(doc);

      // AI 가 p2 에서 생성 둘, p1 에서 하나를 시작하고 끝내지 않는다
      const gens = new Generations(eng, new Reads(eng));
      const begin = async (instance: string) => {
        const g = await gens.begin(ai(doc), { requestId: rid(), base: await latest(doc), scope: null, medium: 'text', instance });
        assert.ok(g.ok, JSON.stringify(g));
        return g.generation;
      };
      const g1 = await begin(p2);
      const g2 = await begin(p2);
      const g0 = await begin('p1');

      // closeGenerations 를 빼거나 false 로 보내면 generation_open 이고 그 화면의 열린 생성 목록이 시작한 차례대로 온다. p1 의 생성은 없다
      for (const close of [undefined, false]) {
        const base = await latest(doc);
        const r = await remove(doc, p2, close);
        assert.deepEqual([r.ok, r.error, r.reason, r.summary], [false, 'INVALID_STATE', 'generation_open', 'The AI started 2 output generations on this screen and has not finished them']);
        assert.deepEqual(r.openGenerations.map((g: { id: string; participant: string }) => [g.id, g.participant]), [[g1, AI_ID], [g2, AI_ID]]);
        assert.ok(r.openGenerations.every((g: { startedAt: string }) => !Number.isNaN(Date.parse(g.startedAt))), JSON.stringify(r.openGenerations));
        assert.equal(await latest(doc), base, '거절은 아무것도 바꾸지 않았다');
      }

      // AI 키는 closeGenerations 를 주어도 서버가 403 으로 막는다
      const base0 = await latest(doc);
      const byKey = await post(`/api/documents/${doc}/instance-active`, { requestId: rid(), base: base0, instance: p2, active: false, closeGenerations: true }, aiK);
      assert.equal(byKey.status, 403);
      // closeGenerations 는 지우기에만 쓰고 true 나 false 다
      const withRestore = await (await post(`/api/documents/${doc}/instance-active`, { requestId: rid(), base: base0, instance: p2, active: true, closeGenerations: true })).json();
      assert.deepEqual([withRestore.ok, withRestore.error], [false, 'INVALID_INPUT']);
      const notBool = await remove(doc, p2, 'yes');
      assert.deepEqual([notBool.ok, notBool.error], [false, 'INVALID_INPUT']);
      assert.equal(await latest(doc), base0);
      assert.deepEqual(await statuses(doc, [g1, g2, g0]), ['open', 'open', 'open']);

      // 앞의 거절이 closeGenerations 보다 먼저 난다. 지금 고치는 화면, 합치지 않은 변경. 생성은 닫히지 않는다
      await moveTo(doc, p2);
      const editing = await remove(doc, p2, true);
      assert.deepEqual([editing.ok, editing.reason, editing.openGenerations], [false, 'editing_instance', undefined]);
      await op(doc, [{ op: 'row.add', input: { list: 'scene', lines: ['합치지 않은 장면'] } }]);
      await moveTo(doc, 'p1');
      const pending = await remove(doc, p2, true);
      assert.deepEqual([pending.ok, pending.reason], [false, 'pending_changes']);
      assert.deepEqual(await statuses(doc, [g1, g2, g0]), ['open', 'open', 'open']);
      await merge(doc);

      // true 이면 그 화면의 열린 생성을 닫고 지운다. 지우기 revision 하나이고 cause 와 요약에 닫은 것을 적는다. 다른 화면의 생성은 그대로다
      const base1 = await latest(doc);
      const removed = await remove(doc, p2, true);
      assert.equal(removed.ok, true, JSON.stringify(removed));
      assert.equal(removed.summary, `Screen removed: ${p2} "둘째". Closed 2 unfinished generations`);
      assert.equal(await latest(doc), removed.revision);
      const row = await st.transaction(doc, async (tx) => ({ rev: await tx.revision(removed.revision), changes: await tx.changesOf(removed.revision) }));
      assert.equal(row.rev!.kind, 'instance');
      assert.equal(row.rev!.branch, COMMON);
      assert.deepEqual(row.rev!.cause, { deactivateInstance: { instance: p2, closedGenerations: [g1, g2] } });
      assert.deepEqual(row.changes.map((c) => [c.record, (c.before as InstanceContent).active, (c.after as InstanceContent).active]), [[p2, true, false]]);
      assert.deepEqual(await statuses(doc, [g1, g2, g0]), ['closed', 'closed', 'open']);

      // AI 는 read_changes 로 안다. 닫힌 생성의 finish_generation 은 generation_closed 이고 재료 글은 남는다
      let g3 = '';
      const client = new Client({ name: 'instance-remove-close', version: '1.0' });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${srv.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiK}` } } }));
      try {
        const changes = await callText(client, 'read_changes', { document: doc, since: base1 });
        assert.ok(changes.includes(`Screen removed: ${p2} "둘째". Closed 2 unfinished generations`), changes);
        const body = `<<${scene}>>\n영희가 온다`;
        const closedText = (g: string) => `Generation ${g} was closed when screen ${p2} was removed. If the person wants the output, bring the screen back with restore_instance and start again from begin_generation`;
        const fin = await call(client, 'finish_generation', { document: doc, generation: g1, body });
        assert.deepEqual([fin.ok, fin.error, fin.reason, fin.summary], [false, 'INVALID_STATE', 'generation_closed', closedText(g1)]);
        const material = await st.transaction(doc, async (tx) => tx.blob((await tx.generation(g1))!.material));
        assert.ok(material?.includes('둘째 화면의 장면'), '닫힌 생성의 재료 글은 지우지 않는다');

        // 되살려도 닫힌 생성은 다시 열지 않는다. 다시 시작한 생성은 끝낼 수 있다
        const back = await restore(doc, p2);
        assert.equal(back.ok, true, JSON.stringify(back));
        assert.equal(back.summary, `Screen restored: ${p2} "둘째"`);
        assert.deepEqual(await statuses(doc, [g1, g2]), ['closed', 'closed']);
        const again = await call(client, 'finish_generation', { document: doc, generation: g2, body });
        assert.deepEqual([again.ok, again.reason, again.summary], [false, 'generation_closed', closedText(g2)]);
        g3 = await begin(p2);
        const done = await call(client, 'finish_generation', { document: doc, generation: g3, body });
        assert.equal(done.ok, true, JSON.stringify(done));
      } finally {
        await client.close();
      }

      // 열린 생성이 없으면 closeGenerations 가 true 여도 보통의 지우기다
      const plain = await remove(doc, p2, true);
      assert.equal(plain.ok, true, JSON.stringify(plain));
      assert.equal(plain.summary, `Screen removed: ${p2} "둘째"`);
      assert.deepEqual((await st.transaction(doc, (tx) => tx.revision(plain.revision)))!.cause, { deactivateInstance: { instance: p2 } });

      // 작업 묶음으로 내보내고 가져와도 closed 는 그대로다(032 41.9절 7번)
      const bundle = path.join(dataDir, `close-generations-${target.name}.zip`);
      await exportWorkBundle(st, doc, bundle);
      const there = await openStorage(`sqlite:${path.join(dataDir, `close-generations-imported-${target.name}.sqlite`)}`);
      try {
        const id = (await importStorage(there, bundle)).works[0].id;
        const got: Array<string | undefined> = [];
        await there.transaction(id, async (tx) => {
          for (const g of [g1, g2, g3, g0]) got.push((await tx.generation(g))?.status);
        });
        assert.deepEqual(got, ['closed', 'closed', 'done', 'open']);
      } finally {
        await there.close();
      }

      // 닫기는 지우기와 같은 저장 작업이다. 뒤의 거절(외부 연결의 실행)이 나면 생성도 닫히지 않는다. 외부 연결 화면에는 생성을 시작하지
      // 못하므로 열린 생성과 실행 기록을 저장소에 바로 넣는다
      const link = (await eng.addInstance(ai(doc), { requestId: rid(), base: await latest(doc), connection: 'vendor' })) as OperationOk & { instance: string };
      assert.equal(link.ok, true, JSON.stringify(link));
      const T0 = new Date().toISOString();
      const gl = await st.transaction(doc, async (tx) => {
        const id = await tx.nextId('gen');
        const g = (await tx.generation(g0))!;
        await tx.insertGeneration({ ...g, id, requestId: `link-${id}`, createdAt: T0, instance: link.instance });
        await tx.insertTransmission(
          {
            id: 'tr-close', instance: link.instance, representation: null, kind: 'send', artifact: 'a', generation: id, bundle: 'b'.repeat(64), format: 'aic-text/1',
            includeMaterial: false, instructions: null, label: null, unconfirmed: false, participant: AI_ID, aiRequestId: 'q1', aiRequestHash: 'h'.repeat(64), vendorRequestId: 'v-q1',
            vendorRequest: 'r'.repeat(64), protocol: 'aic-link/0.1', apply: null, remove: null, expectedVersion: null, conditional: null, status: 'running',
            reason: null, resultVersion: null, job: null, response: null, createdAt: T0, updatedAt: T0, binding: null,
          },
          { reason: null, results: null, version: null, ord: 1, at: T0 },
        );
        return id;
      });
      const base2 = await latest(doc);
      const running = await remove(doc, link.instance, true);
      assert.deepEqual([running.ok, running.reason], [false, 'transmission_running']);
      assert.equal(await latest(doc), base2);
      assert.deepEqual(await statuses(doc, [gl]), ['open'], '거절한 지우기는 생성도 닫지 않았다');
    });
  });
}
