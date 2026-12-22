// 플러그인의 AI 쪽 MCP 서버(requires.external[].ai, rawdev 2026-12-08, AK evt_4aeadcbe)를 AI 에게 알리는 시험. list_plugins, describe_document,
// start_work 가 ai_servers(서버 이름, 도구, 그 대화창의 aic plugin mcp 명령)를 싣고, 그 칸이 없는 플러그인, 원격 AI, 알림으로 막은 플러그인에는 싣지
// 않는다. aic 로 켠 코어처럼 등록 명령을 바꿔 넣으면 그 명령이 가고, 임시 데이터 폴더에 설치한 플러그인의 ai 칸이 코어까지 그대로 간다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_GUIDE } from '../../packages/core/src/mcp/tool-guide.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Generations, Links, PluginRunner, Switches } from '../../packages/core/src/index.ts';
import { buildMcpServer, GUIDE, START_NOTES } from '../../packages/core/src/mcp/mcp.ts';
import { startCore } from '../../packages/core/src/start.ts';
import type { LoadedPlugin } from '../../packages/core/src/runner/runner.ts';
import { checkManifest, type ExternalTool } from '../../packages/manifest/src/index.ts';
import { installFolder, newPlugin } from '../../packages/cli/src/plugins.ts';
import { layout } from '../../packages/cli/src/paths.ts';
import { runner, story, world, type World } from '../conformance/helpers.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tree = runner.load(path.join(root, 'packages/plugin-tree'));
const temps: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-ai-server-'));
  temps.push(d);
  return d;
};
after(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

const ENTRY: ExternalTool = {
  name: 'Acme Tools',
  kind: 'mcp',
  account: 'none',
  install: true,
  note: 'Gives the AI the Acme tools.',
  ai: { server: 'acme-tools', command: 'npx', args: ['-y', '@acme/mcp@1.4.2'], tools: ['acme_read', 'acme_write'] },
};
/** 스토리 플러그인에 AI 쪽 MCP 서버를 밝힌 것. 나무 플러그인은 그 칸이 없다. */
const storyAi: LoadedPlugin = { ...story, manifest: { ...story.manifest, requires: { os: 'any', external: [ENTRY] } } };
const TOOLS = ['acme_read', 'acme_write'];
const setupAll = (pkg: string) => ({
  'claude-code': `aic plugin mcp ${pkg} --client claude-code`,
  'claude-desktop': `aic plugin mcp ${pkg} --client claude-desktop`,
  codex: `aic plugin mcp ${pkg} --client codex`,
  'gemini-cli': `aic plugin mcp ${pkg} --client gemini-cli`,
});

type Json = Record<string, any>;

async function mcp(w: World, opts: Parameters<typeof buildMcpServer>[6] = {}) {
  const links = new Links(w.engine);
  const server = buildMcpServer(w.engine, w.reads, new Generations(w.engine, w.reads), new Switches(w.engine), links, w.ai.participant, opts);
  const client = new Client({ name: 'ai-server-test', version: '1' });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  await client.connect(c);
  const call = async (name: string, args: Record<string, unknown>): Promise<Json> => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    assert.ok(!r.isError, r.content[0]?.text);
    return JSON.parse(r.content[0].text) as Json;
  };
  return {
    client,
    call,
    close: async () => {
      await client.close();
      await server.close();
      await links.close();
    },
  };
}

const plugin = (listed: Json, pkg: string) => (listed.plugins as Json[]).find((p) => p.package === pkg)!;
const guide = (described: Json, pkg: string) => (described.guides as Json[]).find((g) => g.package === pkg)!;

test('MCP 도구 설명은 AI 쪽 MCP 서버를 스스로 확인하고, 없으면 사람에게 한 번 명령을 알리고, 명령을 돌리지 말라고 한다', async () => {
  // ai_servers 를 싣는 세 도구의 설명이 같은 말을 하므로 안내문에서 뺐다(draft_guide_split.md 2.3절 When you start 6번)
  assert.ok(!GUIDE.includes('ai_servers'));
  const w = await world(undefined, [storyAi]);
  const m = await mcp(w, { ip: '127.0.0.1' });
  try {
    const tools = (await m.client.listTools()).tools;
    const said = (name: string) => tools.find((t) => t.name === name)?.description ?? '';
    // start_work 의 규칙은 ai_servers 가 있는 답의 notes 로 옮겼다(2026-12-10). 설명에는 칸 이름만 있다
    assert.match(START_NOTES.aiServers, /if you do not have those tools, tell the person once, with the command and that they restart the chat app after running it, and do not run the command yourself\. Until then, work with the tools you have and say what you cannot do\./);
    assert.doesNotMatch(said('start_work'), /restart the chat app/);
    // 명령을 스스로 돌리지 말라는 것은 list_plugins 의 설명에 짧게 남고, 온전한 글은 read_tool_guide 의 절에 있다(rawdev 2026-12-19)
    assert.match(said('list_plugins'), /Never run an ai_servers setup command yourself\./);
    for (const name of ['list_plugins', 'describe_document']) assert.match(TOOL_GUIDE[name], /if you do not have those tools, tell the person once and do not run the command yourself/, name);
  } finally {
    await m.close();
    await w.storage.close();
  }
});

test('list_plugins, describe_document, start_work: ai_servers 와 대화창마다의 aic plugin mcp 명령을 싣는다. 그 칸이 없는 플러그인, 연 작업이 쓰지 않는 플러그인, 막은 플러그인, 원격 AI 의 명령은 싣지 않는다', async () => {
  assert.equal(checkManifest(storyAi.manifest), null);
  const w = await world(undefined, [storyAi, tree]);
  const treeDoc = (await w.engine.createDocument({ participant: AI_ID }, { title: '나무 작업', plugin: tree.manifest.id })).documentId;
  let onScreen: string[] = [];
  const local = await mcp(w, { ip: '127.0.0.1', session: { screens: () => 1, screenWorks: () => onScreen } });
  try {
    const tools = (await local.client.listTools()).tools;
    for (const name of ['list_plugins', 'describe_document', 'start_work']) assert.match(TOOL_GUIDE[name], /ai_servers/, name);
    assert.ok(tools.some((t) => t.name === 'list_plugins'));

    // start_work 전에는 대화창을 모르므로 네 대화창의 명령을 모두 싣는다. list_plugins 에는 note 가 없다(requires 에 이미 있다)
    const listed = await local.call('list_plugins', {});
    assert.deepEqual(plugin(listed, 'aic.story').ai_servers, [{ server: 'acme-tools', tools: TOOLS, setup: setupAll('aic.story') }]);
    assert.equal('ai_servers' in plugin(listed, tree.manifest.id), false, '그 칸이 없는 플러그인의 답은 전과 같다');
    // describe_document 의 화면 사용법에는 note 도 싣는다
    const described = await local.call('describe_document', { document: w.documentId });
    assert.deepEqual(guide(described, 'aic.story').ai_servers, [{ server: 'acme-tools', tools: TOOLS, note: 'Gives the AI the Acme tools.', setup: setupAll('aic.story') }]);
    const treeDescribed = await local.call('describe_document', { document: treeDoc });
    assert.ok((treeDescribed.guides as Json[]).every((g) => !('ai_servers' in g)));

    // start_work 는 사람이 화면에 연 작업이 쓰는 플러그인의 것만 싣는다
    const none = await local.call('start_work', { client: 'codex' });
    assert.equal('ai_servers' in none, false, '연 작업이 없다');
    assert.deepEqual(none.notes, [START_NOTES.discussion], 'ai_servers 가 없으면 그 할 일도 없다. 번갈아 쓰기의 한 줄은 깨울 수 있는 두 앱에만 늘 있다');
    onScreen = [treeDoc];
    assert.equal('ai_servers' in (await local.call('start_work', { client: 'codex' })), false, '연 작업이 그 칸이 없는 플러그인만 쓴다');
    onScreen = [treeDoc, w.documentId];
    const started = await local.call('start_work', { client: 'codex' });
    assert.deepEqual(started.ai_servers, [{ plugin: 'aic.story', server: 'acme-tools', tools: TOOLS, note: 'Gives the AI the Acme tools.', setup: { codex: 'aic plugin mcp aic.story --client codex' } }]);
    // ai_servers 가 있는 답에만 할 일이 맨 앞의 notes 로 붙는다(2026-12-10)
    assert.deepEqual(started.notes, [START_NOTES.aiServers, START_NOTES.discussion]);
    // start_work 뒤에는 그 대화창의 명령만 싣는다
    assert.deepEqual(plugin(await local.call('list_plugins', {}), 'aic.story').ai_servers[0].setup, { codex: 'aic plugin mcp aic.story --client codex' });
    assert.deepEqual(guide(await local.call('describe_document', { document: w.documentId }), 'aic.story').ai_servers[0].setup, { codex: 'aic plugin mcp aic.story --client codex' });
    // 목록에 없는 대화창은 --client 없이 네 대화창의 명령을 모두 보이는 명령이다
    const other = await local.call('start_work', { client: 'other' });
    assert.deepEqual(other.ai_servers[0].setup, { other: 'aic plugin mcp aic.story' });
    assert.deepEqual(other.notes, [START_NOTES.aiServers], '깨울 수 없는 대화창에는 번갈아 쓰기의 한 줄이 없다');

    // 등록 사이트의 알림으로 막은 플러그인의 서버는 들이라고 권하지 않는다
    w.engine.advisory = (p) => (p.manifest.id === 'aic.story' ? { blocked: true, line: 'Blocked by a registry site advisory' } : null);
    assert.equal('ai_servers' in plugin(await local.call('list_plugins', {}), 'aic.story'), false);
    assert.equal('ai_servers' in (await local.call('start_work', { client: 'codex' })), false);
    w.engine.advisory = () => null;
  } finally {
    await local.close();
  }

  // 원격 AI(ip 가 없는 연결)에게는 이 컴퓨터의 aic 명령을 싣지 않는다. 서버 이름과 도구만 간다
  const remote = await mcp(w);
  try {
    assert.deepEqual(plugin(await remote.call('list_plugins', {}), 'aic.story').ai_servers, [{ server: 'acme-tools', tools: TOOLS }]);
    assert.deepEqual(guide(await remote.call('describe_document', { document: w.documentId }), 'aic.story').ai_servers, [{ server: 'acme-tools', tools: TOOLS, note: 'Gives the AI the Acme tools.' }]);
  } finally {
    await remote.close();
    await w.storage.close();
  }
});

test('aic 로 켠 코어처럼 등록 명령을 바꿔 넣으면 그 명령이 간다. 임시 데이터 폴더에 설치한 플러그인의 ai 칸이 코어까지 그대로 간다', { timeout: 120_000 }, async () => {
  const data = tmp();
  const dir = path.join(tmp(), 'plugin-acme');
  newPlugin(layout(path.join(root, 'packages/cli/src')).templateDir, 'test.acme', dir);
  const file = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  manifest.requires = { os: 'any', external: [ENTRY] };
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  installFolder({ data, bundled: [] }, dir, await PluginRunner.create(), false, () => {});

  const core = await startCore({
    port: 0,
    data,
    language: 'en',
    pluginDirs: [path.join(data, 'plugins')],
    log: () => {},
    error: () => {},
    pluginMcpCommand: (pkg, client) => `"/usr/bin/node" "/opt/aic/bin/aic.js" plugin mcp ${pkg} --client ${client} --data /srv/aic`,
  });
  const client = new Client({ name: 'ai-server-http-test', version: '1' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`${core.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${core.keys.ai}` } } }));
    const r = (await client.callTool({ name: 'list_plugins', arguments: {} })) as { content: { text: string }[] };
    const listed = JSON.parse(r.content[0].text) as Json;
    assert.deepEqual(plugin(listed, 'test.acme').requires.external, [ENTRY]);
    assert.deepEqual(plugin(listed, 'test.acme').ai_servers[0].setup['gemini-cli'], '"/usr/bin/node" "/opt/aic/bin/aic.js" plugin mcp test.acme --client gemini-cli --data /srv/aic');
  } finally {
    await client.close();
    await core.close();
  }
});
