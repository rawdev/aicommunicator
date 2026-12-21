// 외부 연결의 끝에서 끝까지(032 9절). AI 는 MCP 도구로 결과물을 만들고, 외부 연결 인스턴스를 더하고, 사람이 화면에서 옮기기에
// 동의한 뒤 보내고 관찰한다. 코어의 link 모듈은 메모리 안 연결로 시험용 서버에 붙는다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_GUIDE } from '../../packages/core/src/mcp/tool-guide.ts';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, fixedConnections, HUMAN_ID, Links, openStorage, outsideMark, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { runner, story } from '../conformance/helpers.ts';
import { LinkTestServer } from '../fixtures/link-server.ts';
import { choose } from './start-helper.ts';

let storage: Storage;
let server: CoreServer;
let links: Links;
let aiKey: string;
let humanKey: string;
const tool = new LinkTestServer({ support: { observe: true } });
// 바깥 글의 표식은 부를 때마다 새로 정한다. 같은 요청 id 의 저장한 응답을 견주는 시험이라 표식을 고정한다(코어가 같은 프로세스에서 돈다).
outsideMark.make = () => 'a1b2c3d4';

before(async () => {
  storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([[story.manifest.id, story]]);
  const engine = new Engine(storage, runner, plugins);
  engine.connections = fixedConnections({ 'md-folder': { transport: 'stdio', command: 'node', args: ['md-server.js'], title: 'md 폴더' } });
  links = new Links(engine, { transports: () => tool.connect() });
  server = await startCoreServer({ engine, auth, plugins, port: 0, links });
});

after(async () => {
  await server.close();
  await links.close();
  await storage.close();
});

const callText = async (c: Client, name: string, args: Record<string, unknown>) => ((await c.callTool({ name, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
const call = async (c: Client, name: string, args: Record<string, unknown>) => JSON.parse(await callText(c, name, args));
const api = async (p: string, body?: unknown) =>
  (await fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })).json();

test('AI 가 결과물을 만들고 외부 연결 인스턴스를 더한 뒤, 사람이 옮기기에 동의하면 MCP 도구로 보내고 관찰한다. 화면에는 link 알림이 간다', async () => {
  const ai = new Client({ name: 'link-ai', version: '1.0' });
  await ai.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  const tools = (await ai.listTools()).tools;
  const names = tools.map((t) => t.name);
  for (const n of ['read_link', 'send_artifact', 'observe_representation']) assert.ok(names.includes(n), n);
  // 재료 글은 기본으로 보내지 않는다(032 31.2절 6번)
  for (const n of ['send_artifact', 'update_representation']) {
    const material = (tools.find((t) => t.name === n)!.inputSchema.properties as Record<string, { description?: string }>).include_material;
    assert.match(material.description ?? '', /only when decided with the person/, n);
    // 도구 설명은 짧고 온전한 규칙은 read_tool_guide 의 도구 절에 있다(rawdev 2026-12-19)
    assert.match(TOOL_GUIDE[n], /- include_material: .*If left out, it is not included/, n);
  }

  const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '외부 연결' }));
  const doc = made.documentId;
  const events = await fetch(`${server.url}/api/documents/${doc}/events`, { headers: { authorization: `Bearer ${humanKey}` } });
  const reader = events.body!.getReader();
  let sse = '';
  const pump = (async () => {
    const dec = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      sse += dec.decode(value);
    }
  })();

  const rows = await call(ai, 'apply_operation', {
    document: doc,
    request_id: 'l1',
    base_revision: made.revision,
    steps: [
      { op: 'row.add', as: '$a', input: { list: 'scene', lines: ['영희가 도착한다'] } },
      { op: 'row.add', as: '$b', input: { list: 'scene', lines: ['떠올린다'] } },
    ],
  });
  const [a, b] = [rows.ids.$a, rows.ids.$b];
  const begun = JSON.parse((await callText(ai, 'begin_generation', { document: doc, request_id: 'l2', base_revision: rows.revision })).split('\n\nMaterial text\n')[0]);
  const finished = await call(ai, 'finish_generation', { document: doc, generation: begun.generation, body: `<<${a}>>\n영희가 역에 닿았다\n\n<<${b}>>\n여름을 떠올린다` });
  assert.equal(finished.ok, true, JSON.stringify(finished));

  const described = await call(ai, 'describe_document', { document: doc });
  assert.deepEqual(described.connections, [{ name: 'md-folder', title: 'md 폴더', transport: 'stdio' }]);
  assert.doesNotMatch(JSON.stringify(described), /md-server\.js/, '명령과 주소는 AI 에게 보이지 않는다');
  const added = await call(ai, 'add_instance', { document: doc, request_id: 'l3', base_revision: begun.revision, connection: 'md-folder' });
  assert.equal(added.instance, 'p2', JSON.stringify(added));
  const early = await call(ai, 'send_artifact', { document: doc, request_id: 'l4', artifact: finished.artifact });
  assert.equal(early.reason, 'not_editing_instance');
  assert.equal(tool.calls.length, 0);

  const proposed = await call(ai, 'propose_switch', { document: doc, request_id: 'l5', base_revision: added.revision, to: 'p2', reason: '그림 도구로 보내자' });
  const inst = await api(`/api/documents/${doc}/instances`);
  const agreed = await api(`/api/documents/${doc}/switch`, { proposal: proposed.proposal.id, action: 'agree', base: inst.latest, requestId: 'h-1' });
  assert.equal(agreed.switched, true, JSON.stringify(agreed));

  const link = await call(ai, 'read_link', { document: doc, refresh: true });
  assert.equal(link.description.supportLevel, 'send_observe');
  assert.match(link.text, /Send and observe/);
  const r = await call(ai, 'send_artifact', { document: doc, request_id: 'l6', artifact: finished.artifact, label: '수채화', include_material: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.transmission.status, 'done');
  assert.equal(r.transmission.includeMaterial, false);
  assert.equal(r.transmission.representation.label, '수채화');
  const again = await call(ai, 'send_artifact', { document: doc, request_id: 'l6', artifact: finished.artifact, label: '수채화', include_material: false });
  assert.deepEqual(again.transmission, r.transmission);
  assert.equal(tool.callsOf('aic_send').length, 1);
  const o = await call(ai, 'observe_representation', { document: doc, representation: r.transmission.representation.id });
  assert.equal(o.ok, true, JSON.stringify(o));
  assert.equal(o.observation.version, r.transmission.version);
  assert.match(o.summary, /No change in the checked scope/);
  const bad = await call(ai, 'observe_representation', { document: doc, representation: r.transmission.representation.id, transmission: r.transmission.id });
  assert.equal(bad.error, 'INVALID_INPUT');
  assert.match(await callText(ai, 'read_concept', { document: doc }), /^Editing now: p2 md 폴더 \(connection md-folder\)/);
  await ai.close();

  await new Promise((done) => setTimeout(done, 50));
  assert.ok(sse.includes(`event: link\ndata: ${r.transmission.id}`), sse);
  assert.ok(sse.includes(`event: link\ndata: ${o.observation.id}`), sse);
  await reader.cancel();
  await pump.catch(() => {});
});
