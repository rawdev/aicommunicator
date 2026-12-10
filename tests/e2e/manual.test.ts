// 037 플러그인 설명서 두 단계를 MCP 와 호스트 API 로 본다. list_plugins 의 설명서와 예제 칸, read_plugin_manual 의 글과 json,
// 설치되지 않은 플러그인 알림, 호스트의 설명서 읽기와 예제 내보내기(사람 키만), 플러그인 창이 설명서를 그리는 Markdown 함수.
import { koreanHost } from './host-lang.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type LoadedPlugin, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { runner, story } from '../conformance/helpers.ts';
import { fixture } from '../fixtures/fixture-plugin.ts';

const fixturesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures');
let dir = '';
let storage: Storage;
let server: CoreServer;
let aiKey: string;
let humanKey: string;

/** 쪽지 시험 플러그인에 설명서와 예제를 붙인 복사본. 예제는 설치되지 않은 rawdev.board 도 쓴다. */
function withDocs(): LoadedPlugin {
  dir = fs.mkdtempSync(path.join(fixturesDir, 'tmp-e2e-manual-'));
  fs.copyFileSync(path.join(fixturesDir, 'plugin-fixture', 'logic.js'), path.join(dir, 'logic.js'));
  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({ ...fixture.manifest, manual: 'docs/manual.md', samples: [{ id: 'first', title: '쪽지 한 장', about: '쪽지를 적는다', file: 'samples/first.json' }] }),
  );
  fs.mkdirSync(path.join(dir, 'docs'));
  fs.mkdirSync(path.join(dir, 'samples'));
  fs.writeFileSync(path.join(dir, 'docs', 'manual.md'), '# 쪽지 설명서\n\n| 기능 | 조작 |\n| --- | --- |\n| 더하기 | `note.add` |\n');
  const sample = {
    format: 'aic-sample/1',
    title: '쪽지 예제',
    plugins: [
      { package: 'aic.fixture', version: '0.1.0', title: '쪽지' },
      { package: 'rawdev.board', version: '1.0.0' },
    ],
    instances: [{ id: 'p1', package: 'aic.fixture', title: '쪽지' }],
    revisions: [
      { revision: 'h1', who: 'AI', kind: 'init', summary: '작업을 만들었다: 쪽지 예제', changes: [{ record: 'k1', type: 'note', owner: 'p1', before: null, after: { text: '처음 쪽지' } }] },
      {
        revision: 'h2',
        who: 'AI',
        kind: 'op',
        cause: { humanWords: [{ text: '우유를 적어 줘', source: 'relayed_by_ai' }] },
        summary: '쪽지 더함: 우유',
        operations: [{ op: 'note.add', input: { text: '우유' } }],
        changes: [{ record: 'k2', type: 'note', owner: 'p1', before: null, after: { text: '우유' } }],
      },
    ],
  };
  fs.writeFileSync(path.join(dir, 'samples', 'first.json'), JSON.stringify(sample));
  return runner.load(dir);
}

before(async () => {
  storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([story, withDocs()].map((p) => [p.manifest.id, p]));
  server = await startCoreServer({ engine: new Engine(storage, runner, plugins), auth, plugins, port: 0 });
});

after(async () => {
  await server.close();
  await storage.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function connect() {
  const client = new Client({ name: 'test-ai', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  return client;
}
const callText = async (c: Client, tool: string, args: Record<string, unknown>) => ((await c.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
const call = async (c: Client, tool: string, args: Record<string, unknown>) => JSON.parse(await callText(c, tool, args));
const get = (p: string, key = humanKey) => fetch(`${server.url}${p}`, { headers: { authorization: `Bearer ${key}` } });

test('list_plugins 에 설명서와 예제의 있음이 붙고, read_plugin_manual 은 작업 없이 설명서 글과 예제 목록을 준다(037 3절, 5.3절)', async () => {
  const ai = await connect();
  const { plugins } = await call(ai, 'list_plugins', {});
  const row = plugins.find((p: { package: string }) => p.package === 'aic.fixture');
  assert.equal(row.manual, true);
  // 짧은 모양에는 예제의 수만 있고, 목록(id, 제목)은 plugins 로 고를 때와 read_plugin_manual 에 있다(2026-12-10)
  assert.equal(row.samples, 1);
  const [full] = (await call(ai, 'list_plugins', { plugins: ['aic.fixture'] })).plugins;
  assert.deepEqual([full.manual, full.samples], [true, [{ id: 'first', title: '쪽지 한 장' }]]);

  const text = await callText(ai, 'read_plugin_manual', { package: 'aic.fixture' });
  assert.equal(
    text,
    [
      'Manual of aic.fixture 쪽지 0.1.0 (written by the plugin maker)',
      '',
      '# 쪽지 설명서',
      '',
      '| 기능 | 조작 |',
      '| --- | --- |',
      '| 더하기 | `note.add` |',
      '',
      '1 sample. Read one by putting its sample id in sample of read_plugin_manual.',
      '- first: 쪽지 한 장. 쪽지를 적는다',
      '  Plugins used: aic.fixture 0.1.0, rawdev.board 1.0.0 (not installed)',
      '  This sample also uses rawdev.board (not installed).',
    ].join('\n'),
  );
  const asJson = await call(ai, 'read_plugin_manual', { package: 'aic.fixture', form: 'json' });
  assert.equal(asJson.manual, fs.readFileSync(path.join(dir, 'docs', 'manual.md'), 'utf8'));
  assert.deepEqual(asJson.samples[0].missing, ['rawdev.board']);

  const missing = await call(ai, 'read_plugin_manual', { package: 'aic.none' });
  assert.equal(missing.ok, false);
  assert.equal(missing.error, 'TARGET_NOT_FOUND');
  assert.match(missing.summary, /Available plugins: aic\.fixture, aic\.story/);
  await ai.close();
});

test('read_plugin_manual 의 예제: 글은 사람의 말, AI 가 한 일, 화면 변화의 차례이고 조작 원문은 form json 일 때만 있다', async () => {
  const ai = await connect();
  const text = await callText(ai, 'read_plugin_manual', { package: 'aic.fixture', sample: 'first' });
  assert.equal(
    text,
    [
      'Sample first of aic.fixture: 쪽지 한 장',
      '쪽지를 적는다',
      '',
      'Sample work: 쪽지 예제',
      'Plugins used: aic.fixture 0.1.0, rawdev.board 1.0.0 (not installed)',
      'This sample also uses rawdev.board (not installed).',
      'Screens: p1 쪽지(aic.fixture)',
      '',
      '1. (h1) AI: 작업을 만들었다: 쪽지 예제',
      '        Screen changes: k1 note added',
      '2. (h2) Person (relayed by the AI): "우유를 적어 줘"',
      '        AI: 쪽지 더함: 우유',
      '        Screen changes: k2 note added',
      '',
      'Read the raw operations and change contents with form: "json".',
    ].join('\n'),
  );
  assert.doesNotMatch(text, /note\.add/);
  const raw = await call(ai, 'read_plugin_manual', { package: 'aic.fixture', sample: 'first', form: 'json' });
  assert.deepEqual(raw.missing, ['rawdev.board']);
  assert.deepEqual(raw.data.revisions[1].operations, [{ op: 'note.add', input: { text: '우유' } }]);
  assert.equal('text' in raw, false);
  const none = await call(ai, 'read_plugin_manual', { package: 'aic.fixture', sample: 'none' });
  assert.equal(none.error, 'TARGET_NOT_FOUND');
  await ai.close();
});

test('호스트 API: 플러그인 창의 설명서 읽기는 등록 사이트 없이 되고, 예제는 같은 차례의 글이다. 예제 내보내기는 사람 키로만 받는다', async () => {
  const manual = await (await get('/api/plugins/aic.fixture/manual')).json();
  assert.equal(manual.ok, true);
  assert.equal(manual.package, 'aic.fixture');
  assert.match(manual.manual, /^# 쪽지 설명서/);
  assert.deepEqual(manual.samples.map((s: { id: string; missing: string[] }) => [s.id, s.missing]), [['first', ['rawdev.board']]]);
  const sample = await (await get('/api/plugins/aic.fixture/manual?sample=first')).json();
  assert.equal(sample.ok, true);
  assert.deepEqual(sample.sample, { id: 'first', title: '쪽지 한 장', about: '쪽지를 적는다' });
  assert.match(sample.text, /2\. \(h2\) Person \(relayed by the AI\): "우유를 적어 줘"/);
  assert.equal('data' in sample, false, '화면에는 조작 원문을 보내지 않는다');
  const none = await (await get('/api/plugins/aic.none/manual')).json();
  assert.equal(none.ok, false);
  assert.equal(none.error, 'TARGET_NOT_FOUND');
  // 등록 사이트를 쓰지 않는 코어라 플러그인 창의 다른 읽기는 없다
  assert.equal((await get('/api/plugins')).status, 404);

  const made = await (await fetch(`${server.url}/api/documents`, { method: 'POST', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ title: '내보낼 작업', plugin: 'aic.fixture' }) })).json();
  const forAi = await get(`/api/documents/${made.documentId}/sample`, aiKey);
  assert.equal(forAi.status, 403);
  const exported = await (await get(`/api/documents/${made.documentId}/sample`)).json();
  assert.equal(exported.ok, true);
  assert.equal(exported.sample.format, 'aic-sample/1');
  assert.equal(exported.sample.title, '내보낼 작업');
  assert.deepEqual(exported.sample.revisions.map((r: { who: string }) => r.who), ['Person']);
  const missing = await (await get('/api/documents/doc-none/sample')).json();
  assert.equal(missing.error, 'TARGET_NOT_FOUND');
});

// ---- 플러그인 창의 설명서 그리기(037 5.3절). host.js 의 함수를 vm 으로 돌리고 DOM 대신 만든 노드를 본다 ----

const host = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8');
const from = host.indexOf('// ---- 설명서 Markdown(037 5.3절) ----');
const to = host.indexOf('// ---- 설명서 Markdown 끝 ----');

interface FakeNode {
  tag: string;
  props: Record<string, unknown>;
  children: Array<FakeNode | string>;
}
const env = vm.createContext({
  ...koreanHost(),
  h: (tag: string, props: Record<string, unknown> | null, ...children: unknown[]): FakeNode => ({
    tag,
    props: props ?? {},
    children: (children.flat(Infinity) as Array<FakeNode | string | null | undefined | false>).filter((c) => c !== null && c !== undefined && c !== false).map((c) => (typeof c === 'object' ? c : String(c))),
  }),
});
vm.runInContext(`${host.slice(from, to)}\nthis.md = { markdownView, mdInline, withoutLeadingTitle };`, env);
const vmMd = (env as unknown as { md: { markdownView: (t: string) => FakeNode[]; withoutLeadingTitle: (t: string) => string } }).md;

test('설명서 창은 설명서 첫 줄의 큰 제목을 빼고 그린다. 창이 이미 제목을 보이기 때문이다', () => {
  assert.equal(vmMd.withoutLeadingTitle('# 스토리 목록\n\n본문'), '\n본문');
  assert.equal(vmMd.withoutLeadingTitle('\r\n\r\n# 스토리 목록\r\n본문'), '본문');
  assert.equal(vmMd.withoutLeadingTitle('## 작은 제목\n본문'), '## 작은 제목\n본문', '작은 제목은 두는다');
  assert.equal(vmMd.withoutLeadingTitle('본문\n# 뒤의 제목'), '본문\n# 뒤의 제목', '첫 글 줄이 제목일 때만 뺀다');
});
/** vm 안에서 만든 배열은 다른 realm 의 것이라 이 realm 의 값으로 옮겨 견준다. */
const md = { markdownView: (t: string): FakeNode[] => JSON.parse(JSON.stringify(vmMd.markdownView(t))) };

/** 노드 안의 태그 이름 전부. */
function tags(nodes: unknown): string[] {
  const out: string[] = [];
  const walk = (n: unknown) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== 'object') return;
    out.push((n as FakeNode).tag);
    (n as FakeNode).children.forEach(walk);
  };
  walk(nodes);
  return out;
}
/** 노드 안의 글 전부. */
function texts(nodes: unknown): string {
  if (typeof nodes === 'string') return nodes;
  if (Array.isArray(nodes)) return nodes.map(texts).join('');
  return (nodes as FakeNode).children.map(texts).join('');
}

test('설명서 Markdown: 제목, 목록, 표, 코드는 요소로 그리고 HTML, 그림, 링크는 글로만 적는다', () => {
  assert.ok(from > 0 && to > from, 'host.js 에서 설명서 Markdown 함수를 찾는다');
  const nodes = md.markdownView(
    [
      '# 쪽지 설명서',
      '',
      '쪽지를 **적고** `note.add` 로 더한다.',
      '두 줄째 글.',
      '',
      '- 하나',
      '- 둘',
      '1. 첫째',
      '2. 둘째',
      '',
      '| 기능 | 조작 |',
      '| --- | :---: |',
      '| 더하기 | `note.add` |',
      '',
      '```js',
      '<script>alert(1)</script>',
      '```',
      '<img src="http://evil.test/x.png" onerror="alert(1)">',
      '![그림 설명](http://evil.test/y.png)',
      '[바깥 링크](https://evil.test/z) 와 [안쪽](#제목)',
      '---',
    ].join('\n'),
  );
  assert.deepEqual(
    nodes.map((n) => n.tag),
    ['h3', 'p', 'ul', 'ol', 'table', 'pre', 'p', 'hr'],
  );
  assert.equal(texts(nodes[0]), '쪽지 설명서');
  assert.deepEqual(nodes[1].children.map((c) => (typeof c === 'string' ? c : `<${c.tag}>${texts(c)}`)), ['쪽지를 ', '<strong>적고', ' ', '<code>note.add', ' 로 더한다. 두 줄째 글.']);
  assert.deepEqual(nodes[2].children.map(texts), ['하나', '둘']);
  assert.deepEqual(nodes[3].children.map(texts), ['첫째', '둘째']);
  assert.deepEqual(tags(nodes[4]), ['table', 'thead', 'tr', 'th', 'th', 'tbody', 'tr', 'td', 'td', 'code']);
  assert.equal(texts(nodes[5]), '<script>alert(1)</script>', '코드 안의 HTML 은 글이다');
  // HTML, 그림, 링크는 요소가 아니라 글이다. img, a, script 요소는 없다
  assert.ok(!tags(nodes).some((t) => ['img', 'a', 'script', 'iframe'].includes(t)), tags(nodes).join(','));
  assert.equal(texts(nodes[6]), '<img src="http://evil.test/x.png" onerror="alert(1)"> [그림: 그림 설명] 바깥 링크 (https://evil.test/z) 와 안쪽');
  assert.ok(nodes.every((n) => Object.keys(n.props).every((k) => k === 'class')), '속성은 class 뿐이다');
});
