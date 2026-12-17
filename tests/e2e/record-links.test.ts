// 코어 링크(rawdev 2026-12-11)의 끝에서 끝까지. AI 는 MCP 의 apply_operation 으로 core.link.add 를 보내고 read_concept 의 link 로 링크가 가리키는
// record 만 읽는다. 사람의 화면은 GET /api/documents/<id>/record-links?record= 로 고른 record 의 나가는 링크와 들어오는 링크를 읽고, 플러그인 화면은
// GET /api/documents/<id>/screen-links?instance=&record= 로 자기 record 의 링크와 대상의 글을 읽는다(호스트의 readLinks). 휴지통의 작업은
// 둘 다 in_trash 로 거절한다. 엔진과 읽기의 규칙은 tests/conformance/record-link.test.ts 가 본다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, CORE_OPERATION_DESCRIPTIONS, Engine, HUMAN_ID, openStorage, type LoadedPlugin, type Storage } from '../../packages/core/src/index.ts';
import { GUIDE } from '../../packages/core/src/mcp/mcp.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { runner, story, storyDir } from '../conformance/helpers.ts';

process.env.AIC_NO_BROWSER = '1';

const tree: LoadedPlugin = runner.load(path.join(storyDir, '..', 'plugin-tree'));
const plugins = new Map([
  [story.manifest.id, story],
  [tree.manifest.id, tree],
]);
let dataDir: string;
let storage: Storage;
let server: CoreServer;
let humanKey: string;
let client: Client;
let n = 0;
const rid = () => `rlk-${(n += 1)}`;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-record-links-'));
  storage = await openStorage(`sqlite:${path.join(dataDir, 'links.sqlite')}`);
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  humanKey = await auth.issue(HUMAN_ID);
  const aiKey = await auth.issue(AI_ID);
  server = await startCoreServer({ engine: new Engine(storage, runner, plugins), auth, plugins, port: 0 });
  client = new Client({ name: 'record-links-ai', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
});
after(async () => {
  await client?.close();
  await server?.close();
  await storage?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const api = async (p: string, body?: unknown) =>
  (
    await fetch(`${server.url}${p}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  ).json();
const text = async (tool: string, args: Record<string, unknown>) =>
  ((await client.callTool({ name: tool, arguments: args })) as { content: Array<{ type: string; text?: string }> }).content.find((x) => x.type === 'text')?.text ?? '';
const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;
async function apply(doc: string, steps: unknown[], extra: Record<string, unknown> = {}) {
  const out = JSON.parse(await text('apply_operation', { document: doc, request_id: rid(), base_revision: await latestOf(doc), steps, ...extra }));
  assert.equal(out.ok, true, JSON.stringify(out));
  return out as { ids?: Record<string, string>; summary: string };
}

/** 스토리(p1)에 장면 둘, 트리(p2)에 노드 둘. 트리는 AI 가 더하고 사람이 편집 화면으로 고른다. */
async function work(title: string) {
  const doc = (await api('/api/documents', { title, plugin: story.manifest.id })).documentId as string;
  const s = (await apply(doc, [
    { op: 'row.add', as: '$a', input: { list: 'scene', lines: ['영희가 도착한다'] } },
    { op: 'row.add', as: '$b', input: { list: 'scene', lines: ['철수가 떠난다'] } },
  ])).ids!;
  const added = JSON.parse(await text('add_instance', { document: doc, request_id: rid(), base_revision: await latestOf(doc), package: tree.manifest.id, title: '할 일' }));
  assert.equal(added.ok, true, JSON.stringify(added));
  const sw = await api(`/api/documents/${doc}/switch`, { requestId: rid(), base: await latestOf(doc), to: added.instance });
  assert.equal(sw.ok, true, JSON.stringify(sw));
  const t = (await apply(doc, [
    { op: 'node.add', as: '$r', input: { title: '공개 준비' } },
    { op: 'node.add', as: '$c', input: { parent: '$r', title: '설치 파일' } },
  ])).ids!;
  return { doc, s, t, p2: added.instance as string };
}

test('AI: describe_document 에 core.link.* 가 있고 안내문은 링크가 커서 없이 된다고 적는다. 늘어난 글은 짧다', async () => {
  assert.match(GUIDE, /Memos, links, work intent, reads and generation do not need it/);
  assert.match(GUIDE, /suggest joining them with core\.link\.add/);
  assert.match(GUIDE, /read the link's targets with read_concept link/);
  const ops = CORE_OPERATION_DESCRIPTIONS.filter((o) => o.op.startsWith('core.link.'));
  assert.deepEqual(ops.map((o) => o.op), ['core.link.add', 'core.link.update', 'core.link.remove']);
  const { doc } = await work('설명');
  const d = await text('describe_document', { document: doc });
  for (const op of ['core.link.add', 'core.link.update', 'core.link.remove']) assert.ok(d.includes(op), op);
});

test('AI: core.link.add 로 만들고 read_concept link 로 화면마다 읽는다. 출발 화면을 읽으면 링크 칸이 붙는다. scope 와 함께 주면 거절한다', async () => {
  const { doc, s, t, p2 } = await work('링크');
  const made = await apply(doc, [{ op: 'core.link.add', input: { from: s.$a, targets: [t.$c, s.$b], label: '참고' } }]);
  assert.match(made.summary, /Link added \(lnk1 "참고"/);
  const read = await text('read_concept', { document: doc, link: 'lnk1' });
  assert.match(read, /^Link lnk1 "참고", work /);
  assert.match(read, new RegExp(`Screen ${p2} "할 일": ${t.$c}\\.`));
  assert.match(read, /설치 파일/);
  assert.match(read, /철수가 떠난다/);
  const json = JSON.parse(await text('read_concept', { document: doc, link: 'lnk1', form: 'json' }));
  assert.deepEqual(json.screens.map((x: { instance: string }) => x.instance), [p2, 'p1']);
  assert.equal(json.text, undefined);
  const p1 = await text('read_concept', { document: doc, instance: 'p1' });
  assert.ok(p1.includes(`- lnk1 "참고" from ${s.$a}: ${t.$c} in ${p2} "할 일"; ${s.$b} in p1 "`), p1);
  const bad = JSON.parse(await text('read_concept', { document: doc, link: 'lnk1', scope: s.$a }));
  assert.equal(bad.error, 'INVALID_INPUT');
  const none = JSON.parse(await text('read_concept', { document: doc, link: 'lnk9' }));
  assert.equal(none.error, 'TARGET_NOT_FOUND');
});

test('사람: record-links 로 고른 record 의 나가는 링크와 들어오는 링크를 읽는다', async () => {
  const { doc, s, t, p2 } = await work('사람');
  await apply(doc, [{ op: 'core.link.add', input: { from: s.$a, targets: [t.$c], label: '참고' } }]);
  await apply(doc, [{ op: 'core.link.add', input: { from: t.$r, targets: [s.$a] } }]);
  const got = await api(`/api/documents/${doc}/record-links?record=${s.$a}`);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.outgoing.map((l: { id: string }) => l.id), ['lnk1']);
  assert.deepEqual(got.outgoing[0].targets[0], { id: t.$c, instance: p2, screen: '할 일', label: got.outgoing[0].targets[0].label, deleted: false });
  assert.match(got.outgoing[0].targets[0].label, /설치 파일/);
  assert.deepEqual(got.incoming.map((l: { id: string; from: { id: string } }) => [l.id, l.from.id]), [['lnk2', t.$r]]);
  const missing = await api(`/api/documents/${doc}/record-links`);
  assert.equal(missing.error, 'INVALID_INPUT');
});

test('플러그인 화면: screen-links 는 그 화면의 record 에서 나가는 링크를 대상 수만으로, record 를 주면 대상의 글과 함께 준다', async () => {
  const { doc, s, t, p2 } = await work('플러그인 화면');
  await apply(doc, [{ op: 'core.link.add', input: { from: t.$c, targets: [s.$a, s.$b], label: '장면' } }]);
  await apply(doc, [{ op: 'core.link.add', input: { from: s.$a, targets: [t.$r] } }]);
  // 트리 화면(p2)의 것만이다. 스토리의 장면에서 나가는 lnk2 는 없다
  const all = await api(`/api/documents/${doc}/screen-links?instance=${p2}`);
  assert.equal(all.ok, true, JSON.stringify(all));
  assert.equal(all.total, 1);
  assert.deepEqual(all.links.map((l: { id: string; from: string }) => [l.id, l.from]), [['lnk1', t.$c]]);
  assert.deepEqual(all.links[0].screens, [{ instance: 'p1', title: all.links[0].screens[0].title, plugin: story.manifest.id, targets: [s.$a, s.$b] }]);
  // record 를 주면 화면마다 좁혀 읽은 글이 붙는다(read_concept 의 link 와 같은 글)
  const one = await api(`/api/documents/${doc}/screen-links?instance=${p2}&record=${t.$c}`);
  assert.equal(one.record, t.$c);
  assert.match(one.links[0].screens[0].text, /영희가 도착한다/);
  assert.match(one.links[0].screens[0].text, /철수가 떠난다/);
  const ai = await text('read_concept', { document: doc, link: 'lnk1' });
  assert.ok(ai.includes(one.links[0].screens[0].text), '같은 글');
  // 다른 화면의 record 를 주면 링크가 없다
  assert.deepEqual((await api(`/api/documents/${doc}/screen-links?instance=${p2}&record=${s.$a}`)).links, []);
  const missing = await api(`/api/documents/${doc}/screen-links`);
  assert.equal(missing.error, 'INVALID_INPUT');
});

test('휴지통의 작업은 링크를 쓰지도 읽지도 않는다(in_trash)', async () => {
  const { doc, s, t } = await work('휴지통');
  await apply(doc, [{ op: 'core.link.add', input: { from: s.$a, targets: [t.$c] } }]);
  const done = await api(`/api/documents/${doc}/trash`, { confirm: true });
  assert.deepEqual(done.trashed, [doc], JSON.stringify(done));
  const add = JSON.parse(await text('apply_operation', { document: doc, request_id: rid(), base_revision: 'h1', steps: [{ op: 'core.link.add', input: { from: s.$b, targets: [t.$c] } }] }));
  assert.equal(add.reason, 'in_trash', JSON.stringify(add));
  const read = JSON.parse(await text('read_concept', { document: doc, link: 'lnk1' }));
  assert.equal(read.reason, 'in_trash', JSON.stringify(read));
  const screen = await api(`/api/documents/${doc}/record-links?record=${s.$a}`);
  assert.equal(screen.reason, 'in_trash', JSON.stringify(screen));
  const plugin = await api(`/api/documents/${doc}/screen-links?instance=p1`);
  assert.equal(plugin.reason, 'in_trash', JSON.stringify(plugin));
});
