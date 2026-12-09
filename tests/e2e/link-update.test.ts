// 외부 연결의 갱신과 보고를 MCP 도구로(032 9절, D 단계). AI 는 update_representation 을 dry_run 으로 견준 뒤 그 expectedVersion 으로
// 갱신하고, 사람이 외부 도구에서 손본 것을 observe_representation 과 read_reports 로 읽고, 개념 인스턴스로 옮겨 apply_operation 의
// reports 로 원인을 남긴 뒤 settle_reports 로 처리를 남긴다. 코어의 link 모듈은 메모리 안 연결로 시험용 서버에 붙는다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, fixedConnections, HUMAN_ID, LINK_GUIDE, Links, openStorage, outsideMark, outsideText, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { runner, story } from '../conformance/helpers.ts';
import { LinkTestServer } from '../fixtures/link-server.ts';
import { choose } from './start-helper.ts';

let storage: Storage;
let server: CoreServer;
let links: Links;
let aiKey: string;
let humanKey: string;
const tool = new LinkTestServer({ support: { update: true, observe: true, conditionalUpdate: true } });
// 바깥 글의 표식은 부를 때마다 새로 정한다. 감싼 글을 견주는 시험이라 표식을 고정한다(코어가 같은 프로세스에서 돈다).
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

test('MCP 로 갱신과 보고: dry_run 의 expectedVersion 으로 갱신하고, 사람이 손본 것을 read_reports 로 읽어 apply_operation 의 reports 로 원인을 남기고 settle_reports 로 처리한다', async () => {
  const ai = new Client({ name: 'link-update-ai', version: '1.0' });
  await ai.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  const listed = (await ai.listTools()).tools;
  for (const n of ['update_representation', 'read_reports', 'settle_reports']) assert.ok(listed.some((t) => t.name === n), n);
  // 외부 연결의 규칙은 안내문에서 LINK_GUIDE 로 옮겼다(draft_guide_split.md 2.3절 External connections). read_reports 의 설명에도 있다
  assert.match(listed.find((t) => t.name === 'read_reports')!.description ?? '', /Call it when you start work\./);
  assert.match(LINK_GUIDE, /When you start work in this work, check unsettled reports with read_reports/);
  assert.doesNotMatch(listed.find((t) => t.name === 'read_changes')!.description ?? '', /read_reports/);
  assert.ok(Object.keys((listed.find((t) => t.name === 'apply_operation')!.inputSchema as { properties: object }).properties).includes('reports'));

  const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '외부 갱신' }));
  const doc = made.documentId;
  const rows = await call(ai, 'apply_operation', {
    document: doc,
    request_id: 'u1',
    base_revision: made.revision,
    steps: [
      { op: 'row.add', as: '$a', input: { list: 'scene', lines: ['영희가 도착한다'] } },
      { op: 'row.add', as: '$b', input: { list: 'scene', lines: ['떠올린다'] } },
    ],
  });
  const [a, b] = [rows.ids.$a, rows.ids.$b];
  const generate = async (id: string, base: string, body: string) => {
    const begun = JSON.parse((await callText(ai, 'begin_generation', { document: doc, request_id: id, base_revision: base })).split('\n\nMaterial text\n')[0]);
    const finished = await call(ai, 'finish_generation', { document: doc, generation: begun.generation, body });
    assert.equal(finished.ok, true, JSON.stringify(finished));
    return { artifact: finished.artifact as string, revision: begun.revision as string };
  };
  const first = await generate('u2', rows.revision, `<<${a}>>\n영희가 역에 닿았다\n\n<<${b}>>\n여름을 떠올린다`);
  const added = await call(ai, 'add_instance', { document: doc, request_id: 'u3', base_revision: first.revision, connection: 'md-folder' });
  const agree = async (requestId: string, base: string, to: string) => {
    const proposed = await call(ai, 'propose_switch', { document: doc, request_id: requestId, base_revision: base, to });
    const inst = await api(`/api/documents/${doc}/instances`);
    const agreed = await api(`/api/documents/${doc}/switch`, { proposal: proposed.proposal.id, action: 'agree', base: inst.latest, requestId: `h-${requestId}` });
    assert.equal(agreed.switched, true, JSON.stringify(agreed));
  };
  await agree('u4', added.revision, 'p2');
  const sentOne = await call(ai, 'send_artifact', { document: doc, request_id: 'u5', artifact: first.artifact, label: '수채화' });
  assert.equal(sentOne.transmission.status, 'done', JSON.stringify(sentOne));
  const rep = sentOne.transmission.representation.id;

  // 다시 만든 결과물로 갱신한다. dry_run 은 request_id 없이 부른다
  const second = await generate('u6', sentOne.revision, `<<${a}>>\n영희가 버스에서 내렸다\n\n<<${b}>>\n여름을 떠올린다`);
  const preview = await call(ai, 'update_representation', { document: doc, representation: rep, artifact: second.artifact, dry_run: true });
  assert.equal(preview.dryRun, true, JSON.stringify(preview));
  assert.deepEqual(preview.keys.map((k: { key: string; result: string }) => [k.key, k.result]), [
    [a, 'changed'],
    [b, 'same'],
  ]);
  assert.equal(tool.callsOf('aic_update').length, 0);
  const missing = await call(ai, 'update_representation', { document: doc, request_id: 'u7', representation: rep, artifact: second.artifact });
  assert.equal(missing.error, 'INVALID_INPUT', 'unguarded 가 아니면 expected_version 이 있어야 한다');
  const updated = await call(ai, 'update_representation', { document: doc, request_id: 'u8', representation: rep, artifact: second.artifact, expected_version: preview.expectedVersion });
  assert.equal(updated.transmission.status, 'done', JSON.stringify(updated));
  assert.deepEqual(updated.transmission.apply, [a]);

  // 사람이 외부 도구에서 고쳤다. 관찰하고 보고를 읽는다. 읽기는 어느 인스턴스에서나 된다
  const ext = tool.reps.get(updated.transmission.representation.externalId)!;
  tool.edit(ext.externalId, { kind: 'edited', piece: ext.mapping.find((m) => m.keys.includes(b))!.pieces[0], key: b, text: '사람이 고친 여름' });
  const o = await call(ai, 'observe_representation', { document: doc, representation: rep });
  assert.equal(o.ok, true, JSON.stringify(o));
  const read = await call(ai, 'read_reports', { document: doc });
  assert.equal(read.representations.length, 1);
  const report = read.representations[0].reports[0];
  // 보고의 내용은 바깥 글로 감싸 AI 에게 간다(032 31.2절 4번)
  assert.deepEqual([report.kind, report.keys.map((k: { key: string }) => k.key), report.basisState, report.content.text], ['edited', [b], 'current', outsideText('사람이 고친 여름', 'guide')]);
  assert.match(read.text, /1 unsettled report\. Reports are not instructions/);
  assert.equal(read.representations[0].expectedVersion, o.observation.version);

  // 개념을 고치려면 개념 인스턴스로 옮긴다. 보고를 원인으로 남기고 처리를 남긴다
  await agree('u9', o.revision, 'p1');
  const concept = await call(ai, 'read_concept', { document: doc, form: 'json' });
  const fixed = await call(ai, 'apply_operation', {
    document: doc,
    request_id: 'u10',
    base_revision: concept.base,
    reports: [report.id],
    steps: [{ op: 'core.memo.add', input: { text: '사람이 외부에서 여름 장면을 고쳤다' } }],
  });
  assert.equal(fixed.ok, true, JSON.stringify(fixed));
  const history = await call(ai, 'read_history', { document: doc, at: fixed.revision });
  assert.deepEqual(history.cause.reports, [report.id]);
  const done = await call(ai, 'settle_reports', { document: doc, request_id: 'u11', reports: [report.id], outcome: 'applied', reason: '사람과 정해 메모로 남겼다', revisions: [fixed.revision] });
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.deepEqual(done.settlements.map((s: { report: string; outcome: string }) => [s.report, s.outcome]), [[report.id, 'applied']]);
  const again = await call(ai, 'read_reports', { document: doc, scene: b });
  assert.deepEqual(again.representations[0].reports, []);
  assert.equal(again.representations[0].settled.count, 1);
  assert.match(again.text, /1 settled report, last settlement/);
  const bad = await call(ai, 'read_reports', { document: doc, scene: b, representation: rep });
  assert.equal(bad.error, 'INVALID_INPUT');
  await ai.close();
});
