// 데이터 넘기기의 두 MCP 도구(draft_plugin_exchange.md 7절). export_data 와 import_data 는 local_only 가 아니어서 원격 AI 도 부르고, 어느 참여자의
// 응답에도 이 컴퓨터의 경로(data 폴더, 데이터 파일의 폴더, 작업 폴더, 임시 폴더)를 싣지 않는다. 작업 폴더가 없어진 뒤의 folder_missing 도 경로 없이
// 답한다. describe_document 는 화면마다 exports, imports, picture 를 싣는다.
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
  assert.equal(described.guides[0].data.exports.shape, 'tree');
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
  assert.equal(tools.length, 9);
  for (const text of tools) for (const p of places) assert.ok(!mentions(text, p), `${p} in ${text.slice(0, 300)}`);
});
