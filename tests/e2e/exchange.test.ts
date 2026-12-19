// 데이터 넘기기의 두 MCP 도구(draft_plugin_exchange.md 7절). export_data 와 import_data 는 local_only 가 아니어서 원격 AI 도 부르고, 어느 참여자의
// 응답에도 이 컴퓨터의 경로(data 폴더, 데이터 파일의 폴더, 작업 폴더, 임시 폴더)를 싣지 않는다. 작업 폴더가 없어진 뒤의 folder_missing 도 경로 없이
// 답한다. describe_document 는 화면마다 exports, imports, picture 를 싣고 guides: [패키지] 로 읽는 전체 사용법에 받는 규정을 싣는다. 대상의 규정에 맞지 않는 데이터는
// data_not_accepted 로 거절되고, map 의 values 와 else 로 바꾸면 들어간다. 원격 AI 는 AI 가 쓴 데이터(data_json, 사람이 올린 JSON 파일의 data_file)도 들인다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, Switches, type Storage } from '../../packages/core/src/index.ts';
import { REMOTE_FOLDER_MISSING_TEXT } from '../../packages/core/src/auth/participants.ts';
import { WorkFolders } from '../../packages/core/src/files/folder.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { stopPngRenderer } from '../../packages/core/src/render/png.ts';
import { TOOL_GUIDE } from '../../packages/core/src/mcp/tool-guide.ts';
import { runner } from '../conformance/helpers.ts';
import { exchangePlugin } from '../fixtures/exchange-fixture.ts';

const tree = exchangePlugin('tree');
const plugins = new Map([[tree.manifest.id, tree]]);
let storage: Storage;
let server: CoreServer;
let engine: Engine;
let dataDir: string;
let humanKey: string;
let localAi: Client;
let remoteAi: Client;
let doc: string;
/** 모든 MCP 응답의 도구와 글. 끝에서 넘기기 도구의 응답에 이 컴퓨터의 경로가 없는지 본다. */
const answers: Array<{ tool: string; text: string }> = [];
let n = 0;
const rid = () => `ex-${(n += 1)}`;

async function mcp(key: string): Promise<Client> {
  const c = new Client({ name: 'exchange-ai', version: '1.0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return c;
}

/** MCP 도구를 부르고 첫 글을 JSON 으로 읽는다. 글은 answers 에 모은다. */
async function call(c: Client, tool: string, args: Record<string, unknown>): Promise<Record<string, any>> {
  const r = (await c.callTool({ name: tool, arguments: args })) as { content: Array<{ type: string; text?: string }> };
  const text = r.content.map((x) => x.text ?? '').join('\n');
  answers.push({ tool, text });
  return JSON.parse(r.content.find((x) => x.type === 'text')?.text ?? '{}') as Record<string, any>;
}

async function api(p: string, body: unknown): Promise<any> {
  const res = await fetch(`${server.url}${p}`, { method: 'POST', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return res.json();
}

const latest = () => storage.transaction(doc, async (tx) => (await tx.latestRevision())!);

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-exchange-e2e-'));
  storage = await openStorage(`sqlite:${path.join(dataDir, 'aic.sqlite')}`);
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  humanKey = await auth.issue(HUMAN_ID);
  const aiKey = await auth.issue(AI_ID);
  engine = new Engine(storage, runner, plugins);
  engine.workFolders = new WorkFolders(engine, { data: dataDir, computer: 'e'.repeat(32), settleMs: 50, settleMaxMs: 500 });
  // 그림이 작업 폴더로 가는 크기를 낮춘다(10MB 짜리 그림 없이 화면의 폴더에 쓰는 길을 본다)
  engine.fileLimits = { ...engine.fileLimits, largeBytes: 64 };
  server = await startCoreServer({ engine, auth, plugins, port: 0 });
  const made = await api('/api/documents', { title: 'exchange', plugin: tree.manifest.id });
  doc = made.documentId;
  const human = { documentId: doc, participant: HUMAN_ID };
  assert.equal((await engine.addInstance(human, { requestId: rid(), base: await latest(), package: tree.manifest.id })).ok, true);
  const ai = { documentId: doc, participant: AI_ID };
  const r = await engine.apply(ai, {
    requestId: rid(),
    base: await latest(),
    steps: [
      { op: 'node.add', as: '$c', input: { name: 'Launch' } },
      { op: 'node.add', input: { name: 'Risks', parent: '$c' } },
      { op: 'node.add', input: { name: 'Budget', parent: '$c' } },
    ],
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  const remote = await api('/api/participants', { kind: 'ai', name: 'Helper' });
  // 원격 참여자는 작업마다 켠 뒤에 들어온다(cursor.md 13절 10번)
  assert.equal((await api(`/api/documents/${doc}/participants`, { participant: remote.participant.id, allowed: true })).ok, true);
  localAi = await mcp(aiKey);
  remoteAi = await mcp(remote.key);
});

after(async () => {
  await localAi.close();
  await remoteAi.close();
  await server.close();
  await storage.close();
  await engine.exchange?.close();
  stopPngRenderer();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('원격 AI: export_data 와 import_data 를 부른다(local_only 가 아니다). describe_document 는 화면마다 exports, imports, picture 를 싣는다', async () => {
  const described = await call(remoteAi, 'describe_document', { document: doc });
  const p1 = described.instances.find((i: { id: string }) => i.id === 'p1');
  assert.deepEqual([p1.exports, p1.imports, p1.picture], ['tree', ['tree', 'list', 'graph', 'table', 'file'], true]);
  // 넘기기의 선언은 늘 싣지 않고 그 화면의 전체 사용법(guides: [패키지])에 있다(rawdev 2026-12-10)
  assert.equal(described.guides[0].data, undefined);
  const [full] = (await call(remoteAi, 'describe_document', { document: doc, guides: ['aic.ex-tree'] })).guides;
  assert.equal(full.data.exports.shape, 'tree');
  // 받는 규정(칸의 종류, 꼭 있어야 하는지, 정한 값)을 밝힌 그대로 싣는다
  assert.equal(full.data.imports[0].fields.name.required, true);
  assert.deepEqual(full.data.imports[0].fields.color.values, ['red', 'blue', 'green', 'gray']);
  const out = await call(remoteAi, 'export_data', { document: doc, instance: 'p1' });
  assert.match(out.data, /^data-\d+$/);
  assert.deepEqual(out.counts, { items: 3, roots: 1, depth: 2, byDepth: [1, 2] });
  const preview = await call(remoteAi, 'import_data', { document: doc, instance: 'p2', data: out.data, preview: true, instructions: { select: { subtree: 'n1', depth: 1 } } });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.deepEqual(preview.create, { node: 1 });
  // 사람이 대상 화면으로 옮긴 뒤 원격 AI 가 실제로 들인다
  const sw = await new Switches(engine).propose({ documentId: doc, participant: HUMAN_ID }, { requestId: rid(), base: await latest(), to: 'p2' });
  assert.equal(sw.ok, true, JSON.stringify(sw));
  const real = await call(remoteAi, 'import_data', { document: doc, data: out.data, request_id: rid(), base_revision: await latest(), human_words: 'copy it' });
  assert.equal(real.ok, true, JSON.stringify(real));
  assert.deepEqual(real.ids, { n1: 'n4', n2: 'n5', n3: 'n6' });
  // 그림: 작업 폴더의 화면 폴더에 쓰이지만 응답에는 경로가 없다
  const pic = await call(remoteAi, 'export_data', { document: doc, instance: 'p1', picture: { format: 'png' } });
  const picIn = await call(remoteAi, 'import_data', { document: doc, data: pic.data, request_id: rid(), base_revision: await latest() });
  assert.equal(picIn.ok, true, JSON.stringify(picIn));
  const row = await storage.transaction(doc, (tx) => tx.workFile(picIn.files.picture));
  assert.deepEqual([row!.location, row!.path], ['folder', `aic-screens/aic.ex-tree/p2/${pic.samples[0].name}`]);
});

test('대상의 규정에 맞지 않으면 import_data 가 data_not_accepted 로 맞지 않는 것을 알리고, map 에 values 와 else 를 주면 들어간다. 대상이 받지 않는 칸은 미리보기의 dropped 에 나온다', async () => {
  // 앞 시험이 편집 인스턴스를 p2 로 옮겼다. AI 가 p2 에 대상(p1)이 받지 않는 색의 노드를 더한다
  const ai = { documentId: doc, participant: AI_ID };
  const added = await engine.apply(ai, {
    requestId: rid(),
    base: await latest(),
    steps: [
      { op: 'node.add', input: { name: 'Rose', color: 'pink' } },
      { op: 'node.add', input: { name: 'Sky', color: 'blue' } },
    ],
  });
  assert.equal(added.ok, true, JSON.stringify(added));
  const [rose, sky] = (added as { created: string[] }).created;
  // n4 는 앞 시험에서 p1 의 n1 을 들인 노드라 src 칸이 있다. 대상은 src 를 받지 않는다
  const out = await call(localAi, 'export_data', { document: doc, instance: 'p2', scope: { records: ['n4', rose, sky] } });
  assert.deepEqual(out.samples.map((s: { name: string }) => s.name), ['Launch', 'Rose', 'Sky']);
  const refused = await call(localAi, 'import_data', { document: doc, instance: 'p1', data: out.data, preview: true });
  assert.deepEqual([refused.ok, refused.error, refused.reason], [false, 'INVALID_INPUT', 'data_not_accepted']);
  assert.match(refused.summary, /^Screen p1 \(aic\.ex-tree\): the data does not fit what it takes, so nothing was imported\. 1 problem: [a-z0-9]+ color: "pink" is not one of the allowed values \("red", "blue", "green", "gray"\)\. Fix map/);
  assert.deepEqual(refused.details.problems, [{ item: rose, field: 'color', value: 'pink', problem: '"pink" is not one of the allowed values ("red", "blue", "green", "gray")' }]);
  assert.equal(refused.details.accepted.fields.color.values.length, 4);
  // AI 가 values 와 else 로 색을 대상의 것으로 바꾼다
  const map = { color: { to: 'color', values: { pink: 'red', blue: 'blue' }, else: 'gray' } };
  const preview = await call(localAi, 'import_data', { document: doc, instance: 'p1', data: out.data, preview: true, instructions: { map, place: { mode: 'append' } } });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.deepEqual(preview.dropped, [{ what: 'field src', count: 1, note: 'the target does not take it' }]);
  assert.deepEqual(preview.received, { fields: ['name', 'color'], extras: ['links'] });
  assert.deepEqual(preview.create, { node: 3 });
  // 사람이 p1 으로 옮긴 뒤 실제로 들인다
  const sw = await new Switches(engine).propose({ documentId: doc, participant: HUMAN_ID }, { requestId: rid(), base: await latest(), to: 'p1' });
  assert.equal(sw.ok, true, JSON.stringify(sw));
  const real = await call(localAi, 'import_data', { document: doc, data: out.data, request_id: rid(), base_revision: await latest(), instructions: { map, place: { mode: 'append' } } });
  assert.equal(real.ok, true, JSON.stringify(real));
  assert.deepEqual(real.dropped, [{ what: 'field src', count: 1, note: 'the target does not take it' }]);
  const colors = await storage.transaction(doc, async (tx) => {
    const view = await engine.history.view(tx, AI_ID);
    return Object.fromEntries([rose, sky, 'n4'].map((src) => {
      const id = real.ids[src] as string;
      const c = view.get(id)!.content as Record<string, unknown>;
      return [c.name, c.color ?? null];
    }));
  });
  assert.deepEqual(colors, { Rose: 'red', Sky: 'blue', Launch: null });
});

test('이 컴퓨터의 AI 도 같은 답이다. 작업 폴더가 없어지면 folder_missing 을 경로 없이 답한다(원격과 이 컴퓨터 모두). 어느 응답에도 이 컴퓨터의 경로가 없다', async () => {
  const out = await call(localAi, 'export_data', { document: doc, instance: 'p1', picture: { format: 'png', size: 500 } });
  const preview = await call(localAi, 'import_data', { document: doc, data: out.data, preview: true });
  assert.equal(preview.files[0].to, 'screen folder');
  const folder = (await engine.workFolders!.folderOf(doc))!;
  fs.rmSync(folder, { recursive: true, force: true });
  for (const c of [remoteAi, localAi]) {
    const missing = await call(c, 'import_data', { document: doc, data: out.data, request_id: rid(), base_revision: await latest() });
    assert.deepEqual([missing.ok, missing.error, missing.reason, missing.summary, missing.details], [false, 'INVALID_STATE', 'folder_missing', REMOTE_FOLDER_MISSING_TEXT, undefined]);
  }
  const exchangeDir = await engine.exchange!.files.folder();
  const places = [dataDir, folder, exchangeDir, os.tmpdir(), fs.realpathSync(os.tmpdir()), os.homedir()];
  const mentions = (text: string, p: string) => text.includes(p) || text.includes(JSON.stringify(p).slice(1, -1)) || text.includes(p.replace(/\\/g, '/'));
  const tools = answers.filter((a) => a.tool === 'export_data' || a.tool === 'import_data').map((a) => a.text);
  assert.equal(tools.length, 13);
  for (const text of tools) for (const p of places) assert.ok(!mentions(text, p), `${p} in ${text.slice(0, 300)}`);
});

test('원격 AI 의 미리보기도 실제 들이기처럼 기준을 본다: 내 history 의 끝보다 앞선 기준, 옮긴 뒤에 도착한 옛 기준, 없는 기준은 실제 들이기와 같은 코드와 까닭과 글로 거절되고 아무것도 남지 않는다', async () => {
  // 앞 시험들이 편집 인스턴스를 p1 으로 옮겼다. 사람이 p1 에 쓴다(원격 AI 에게는 아직 합치지 않은 변경)
  const human = { documentId: doc, participant: HUMAN_ID };
  assert.equal((await engine.apply(human, { requestId: rid(), base: await latest(), steps: [{ op: 'node.add', input: { name: 'Held' } }] })).ok, true);
  const old = await latest();
  const out = await call(remoteAi, 'export_data', { document: doc, instance: 'p2' });
  const instructions = { select: { subtree: 'n4', depth: 1 } };
  // 원격 AI 가 들인다. 그 history 의 끝이 old 뒤로 간다
  const done = await call(remoteAi, 'import_data', { document: doc, data: out.data, request_id: rid(), base_revision: old, instructions });
  assert.equal(done.ok, true, JSON.stringify(done));
  const before = await latest();
  const cases: Array<[string, string, string]> = [
    [old, 'STALE_BASE', 'base_behind_own_end'],
    ['h1', 'INVALID_STATE', 'switched_since_base'],
    ['h99999', 'INVALID_INPUT', 'base_unknown'],
  ];
  for (const [base, error, reason] of cases) {
    const preview = await call(remoteAi, 'import_data', { document: doc, data: out.data, preview: true, base_revision: base, instructions });
    const real = await call(remoteAi, 'import_data', { document: doc, data: out.data, request_id: rid(), base_revision: base, instructions });
    assert.deepEqual([preview.ok, preview.error, preview.reason], [false, error, reason], JSON.stringify(preview));
    assert.deepEqual([real.ok, real.error, real.reason], [false, error, reason], JSON.stringify(real));
    assert.equal(preview.summary, real.summary);
  }
  assert.equal(await latest(), before);
  // 지금의 기준이면 미리보기가 된다(앞서 들인 노드를 고칠 것이 없어 바뀌는 것은 없다)
  const preview = await call(remoteAi, 'import_data', { document: doc, data: out.data, preview: true, base_revision: before, instructions });
  assert.deepEqual([preview.ok, preview.base, preview.items], [true, before, 1], JSON.stringify(preview));
  assert.equal(await latest(), before);
});

test('원격 AI 가 쓴 데이터: data_json(객체와 그 글)과 사람이 올린 JSON 파일의 data_file 로 들인다. 같은 항목 id 면 앞서 만든 record 를 고친다. 1MB 를 넘는 data_json 은 data_json_too_large 이고, 응답에 이 컴퓨터의 경로가 없다', async () => {
  const tools = (await remoteAi.listTools()).tools;
  const tool = tools.find((t) => t.name === 'import_data')!;
  assert.deepEqual(['data', 'data_json', 'data_file'].map((k) => k in (tool.inputSchema.properties ?? {})), [true, true, true]);
  // 도구 설명은 짧고 온전한 규칙은 read_tool_guide 의 import_data 절에 있다(rawdev 2026-12-19)
  assert.match(TOOL_GUIDE.import_data, /a result from outside AIC \(such as a CLI you ran or a file the person gave\) that should go into a screen with the screen's import rules/);
  const from = answers.length;
  // 앞 시험이 작업 폴더를 지웠다. 사람이 올리는 작은 JSON 파일은 DB 의 작업 파일로 넣는다
  engine.fileLimits = { ...engine.fileLimits, largeBytes: 10 * 1024 * 1024 };
  const data = { shape: 'list', fields: { name: 'Check name' }, items: [{ id: 'lint', name: 'Lint' }, { id: 'unit', name: 'Unit tests' }] };
  const preview = await call(remoteAi, 'import_data', { document: doc, data_json: data, preview: true });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.match(preview.data, /^data-\d+$/);
  assert.deepEqual([preview.create, preview.description.counts], [{ node: 2 }, { items: 2 }]);
  const real = await call(remoteAi, 'import_data', { document: doc, data_json: JSON.stringify(data), request_id: rid(), base_revision: await latest() });
  assert.equal(real.ok, true, JSON.stringify(real));
  assert.equal(real.data, preview.data, '객체와 같은 JSON 의 글은 같은 데이터다');
  const lint = real.ids.lint as string;
  // 사람이 AIC 화면에서 JSON 파일을 올리고 원격 AI 가 그 파일 id 로 들인다
  const json = JSON.stringify({ ...data, items: [{ id: 'lint', name: 'Lint (passed)' }, { id: 'e2e', name: 'End to end' }] });
  const res = await fetch(`${server.url}/api/documents/${doc}/files?name=checks.json`, { method: 'POST', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/octet-stream' }, body: json });
  assert.equal(res.status, 200);
  const file = ((await res.json()) as { file: { id: string } }).file.id;
  const fromFile = await call(remoteAi, 'import_data', { document: doc, data_file: file, request_id: rid(), base_revision: await latest() });
  assert.equal(fromFile.ok, true, JSON.stringify(fromFile));
  assert.equal(fromFile.ids.lint, lint, '같은 항목 id 라 앞서 만든 record 를 고친다');
  assert.match(fromFile.newRecords, /^New records: [a-z0-9]+\(node\)$/);
  const changed = await storage.transaction(doc, async (tx) => (await tx.changesOf(fromFile.revision)).find((c) => c.record === lint)!);
  assert.deepEqual([(changed.before as { name: string }).name, (changed.after as { name: string }).name], ['Lint', 'Lint (passed)']);
  // 한도를 넘는 글과 틀린 데이터
  const big = await call(remoteAi, 'import_data', { document: doc, data_json: JSON.stringify({ ...data, items: [{ id: 'x', name: 'y'.repeat(1024 * 1024) }] }), preview: true });
  assert.deepEqual([big.ok, big.error, big.reason], [false, 'RESOURCE_LIMIT', 'data_json_too_large'], JSON.stringify(big).slice(0, 300));
  assert.match(big.summary, /add it with add_file and give its file id in data_file/);
  const twice = await call(remoteAi, 'import_data', { document: doc, data_json: { ...data, items: [{ id: 'a', name: 'A' }, { id: 'a', name: 'B' }] }, preview: true });
  assert.deepEqual([twice.ok, twice.reason], [false, 'data_invalid']);
  assert.match(twice.summary, /id a appears twice/);
  const missing = await call(remoteAi, 'import_data', { document: doc, data_file: 'file-999', preview: true });
  assert.deepEqual([missing.ok, missing.reason], [false, 'data_file_not_found']);
  // 이 시험의 응답에 이 컴퓨터의 경로가 없다
  const places = [dataDir, await engine.exchange!.files.folder(), os.tmpdir(), fs.realpathSync(os.tmpdir()), os.homedir()];
  const mentions = (text: string, p: string) => text.includes(p) || text.includes(JSON.stringify(p).slice(1, -1)) || text.includes(p.replace(/\\/g, '/'));
  const texts = answers.slice(from).map((a) => a.text);
  assert.equal(texts.length, 6);
  for (const text of texts) for (const p of places) assert.ok(!mentions(text, p), `${p} in ${text.slice(0, 300)}`);
});
