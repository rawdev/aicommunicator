// 저장하는 출력의 크기와 패키지의 고정 파일(rawdev 2026-12-15 "플러그인끼리의 데이터교환과 플러그인의 데이터를 분리하자", memos-and-files.md 8절 11번,
// 9절 3번). 저장하는 글에는 1MB 한도가 없다. 논리가 돌려주는 값은 8MB, 합친 파일은 100MB 이고, 글이 10MB 를 넘으면 작업 폴더에 쓰고 다시 만들 글을
// blob 으로 둔다. renderOutput 과 renderPart 가 assets 에 { key, bundle: "ui/viewer.js" } 를 주면 코어가 저장할 때 그 파일의 글을 스크립트 자리에
// 넣고 CSP 의 sha256 과 견준다. 시험의 엔진은 켠 코어처럼 작업 폴더를 쓰고, 저장은 파일에 둔 SQLite 다. 플러그인은 tests/fixtures/bundle-fixture.ts 다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, exportWork, HUMAN_ID, importStorage, openStorage, Reads, type LoadedPlugin, type Storage } from '../../packages/core/src/index.ts';
import { ConceptScreens } from '../../packages/core/src/concept/concept.ts';
import { WorkFiles } from '../../packages/core/src/files/files.ts';
import { WorkFolders } from '../../packages/core/src/files/folder.ts';
import { MAX_MERGED_HTML_BYTES } from '../../packages/core/src/files/merge.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { stopPngRenderer } from '../../packages/core/src/render/png.ts';
import { readZipEntry } from '../../packages/core/src/store/bundle.ts';
import { runner } from '../conformance/helpers.ts';
import { bundleFixture, scriptSha } from '../fixtures/bundle-fixture.ts';
import { encodePng } from '../fixtures/image-encode.ts';

const MB = 1024 * 1024;
/** 파일의 글에 치환 글자와 작업 파일의 키가 아닌 asset: 이 들어도 그대로 들어간다. */
const VIEWER = "(function () {\n  // $& $1 $` $' $$ asset:viewer 한글\n  document.documentElement.setAttribute('data-ran', 'one');\n})();\n";
const VIEWER_TWO = "(function () {\n  document.documentElement.setAttribute('data-ran-two', 'two');\n})();\n";
/** 묶은 플러그인의 한도(5MB) 가까운 스크립트. 3D 엔진을 담은 것 흉내다. */
const BIG_VIEWER = `${VIEWER}/* ${'v'.repeat(5 * MB - 4096)} */\n`;

let dir: string;
let storage: Storage;
let server: CoreServer;
let humanKey: string;
let ai: Client;
let one: LoadedPlugin;
let two: LoadedPlugin;
let big: LoadedPlugin;
let n = 0;
const rid = () => `bundle-${(n += 1)}`;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-output-bundle-'));
  one = bundleFixture(dir, { viewer: VIEWER });
  two = bundleFixture(dir, { id: 'aic.fixture-bundle-two', viewer: VIEWER_TWO });
  big = bundleFixture(dir, { id: 'aic.fixture-bundle-big', viewer: BIG_VIEWER });
  storage = await openStorage(`sqlite:${path.join(dir, 'aic.sqlite')}`);
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  const aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([one, two, big].map((p) => [p.manifest.id, p]));
  const engine = new Engine(storage, runner, plugins);
  engine.workFolders = new WorkFolders(engine, { data: dir, computer: 'aaaabbbbccccddddeeeeffff00002222', settleMs: 150, settleMaxMs: 1200 });
  server = await startCoreServer({ engine, auth, plugins, port: 0 });
  ai = new Client({ name: 'bundle-ai', version: '1.0' });
  await ai.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
});

after(async () => {
  await ai.close();
  await server.close();
  await storage.close();
  stopPngRenderer();
  fs.rmSync(dir, { recursive: true, force: true });
});

const headers = () => ({ authorization: `Bearer ${humanKey}` });
const api = async (p: string, body?: unknown) =>
  (await fetch(`${server.url}${p}`, { method: body === undefined ? 'GET' : 'POST', headers: { ...headers(), 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })).json();
const call = async (tool: string, args: Record<string, unknown>) => JSON.parse(((await ai.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text);
const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;
const outputRow = (doc: string, id: string) => storage.transaction(doc, (tx) => tx.output(id));
const blob = (doc: string, digest: string) => storage.transaction(doc, (tx) => tx.blobBytes(digest));
async function download(doc: string, id: string): Promise<Buffer> {
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${id}/file`, { headers: headers() });
  assert.equal(res.status, 200);
  const body = Buffer.from(await res.arrayBuffer());
  assert.equal(Number(res.headers.get('content-length')), body.length, '알린 길이가 받은 바이트와 같다');
  return body;
}
/** 그 플러그인의 작업을 만들고 첫 쪽지 뒤에 쪽지들을 더한다. */
async function work(plugin: LoadedPlugin, notes: string[]): Promise<string> {
  const made = await api('/api/documents', { title: rid(), plugin: plugin.manifest.id });
  assert.ok(made.documentId, JSON.stringify(made));
  await notesTo(made.documentId, notes);
  return made.documentId as string;
}
async function notesTo(doc: string, notes: string[], instance = 'p1') {
  if (!notes.length) return;
  const r = await call('apply_operation', { document: doc, request_id: rid(), base_revision: await latestOf(doc), instance, steps: notes.map((text) => ({ op: 'note.add', input: { text } })) });
  assert.equal(r.ok, true, JSON.stringify(r));
}
async function screen(doc: string, plugin: LoadedPlugin, notes: string[]): Promise<string> {
  const added = await call('add_instance', { document: doc, request_id: rid(), base_revision: await latestOf(doc), package: plugin.manifest.id, title: rid() });
  assert.equal(added.ok, true, JSON.stringify(added));
  await notesTo(doc, notes, added.instance);
  return added.instance as string;
}
const save = async (doc: string, format: string, extra: Record<string, unknown> = {}) => api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format, ...extra });

const EXEC = /<script>([\s\S]*?)<\/script>/g;
/** 저장한 파일의 스크립트와, CSP 가 허락하는 sha256 과 스크립트의 sha256 이 같은 목록인지. */
function scriptsOf(html: string): string[] {
  const scripts = [...html.matchAll(EXEC)].map((m) => m[1]);
  const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html)?.[1] ?? '';
  const allowed = [...csp.matchAll(/'sha256-([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(scripts.map(scriptSha).sort(), allowed.sort(), 'CSP 의 sha256 은 파일 안 스크립트의 것과 꼭 같다');
  return scripts;
}

test('저장하는 글에는 1MB 한도가 없다: 몇 MB 의 html 과 svg 를 사람과 AI 가 저장하고 바이트 그대로 내려받는다', async () => {
  const size = 5 * MB;
  const doc = await work(one, [`fill:${size}`]);
  const x = 'x'.repeat(size);
  for (const [format, has] of [['html', `<pre hidden>${x}</pre>`], ['svg', `<desc>${x}</desc>`]] as const) {
    const saved = await save(doc, format);
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 500));
    assert.ok(saved.bytes > size);
    const row = (await outputRow(doc, saved.output))!;
    assert.equal(row.path, undefined, '10MB 까지는 DB 에 둔다');
    const bytes = await download(doc, saved.output);
    assert.equal(bytes.length, saved.bytes);
    assert.ok(bytes.equals((await blob(doc, row.digest))!), '내려받은 것이 DB 의 바이트다');
    assert.ok(bytes.includes(has));
    const byAi = await call('save_output', { document: doc, format });
    assert.equal(byAi.ok, true, JSON.stringify(byAi).slice(0, 500));
    assert.ok((await download(doc, byAi.output)).equals(bytes), 'AI 의 저장도 같은 바이트다');
  }
});

test('논리가 돌려주는 값은 여전히 8MB 까지다. 넘으면 RESOURCE_LIMIT 이고 아무것도 남지 않는다', async () => {
  const doc = await work(one, [`fill:${8 * MB}`]);
  for (const format of ['html', 'svg']) {
    const out = await save(doc, format);
    assert.deepEqual([out.ok, out.error], [false, 'RESOURCE_LIMIT'], JSON.stringify(out));
    assert.match(out.summary, /return value of plugin renderOutput is too large/);
  }
  assert.deepEqual((await api(`/api/documents/${doc}/outputs`)).outputs, []);
});

test('패키지의 고정 파일: 저장한 파일에 그 글이 들고 CSP 의 sha256 과 같다. 작업의 글과 작업 파일은 그대로이고, 플러그인의 파일이 바뀌어도 저장한 파일은 같다', async () => {
  const changing = bundleFixture(dir, { id: one.manifest.id, viewer: VIEWER });
  const doc = await work(one, ['<script>asset:viewer</script> $& asset:viewer $1']);
  const png = encodePng(8, 8, { color: [1, 2, 3, 255] });
  const photo = path.join(dir, 'photo.png');
  fs.writeFileSync(photo, png);
  const added = await call('add_file', { document: doc, path: photo });
  await notesTo(doc, [added.file.id]);
  const saved = await save(doc, 'html');
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const html = (await download(doc, saved.output)).toString('utf8');
  assert.deepEqual(scriptsOf(html), [VIEWER], '파일의 글 그대로다');
  assert.ok(html.includes('<p>&lt;script&gt;asset:viewer&lt;/script&gt; $&amp; asset:viewer $1</p>'), '작업의 글은 건드리지 않는다');
  assert.ok(html.includes(`<img src="data:image/png;base64,${png.toString('base64')}"`), '작업 파일은 지금처럼 내려받을 때 합친다');
  const row = (await outputRow(doc, saved.output))!;
  assert.deepEqual(row.assets?.map((a) => a.file), [added.file.id], '출력의 파일 목록에는 작업 파일만 있다');
  assert.ok((await blob(doc, row.digest))!.includes(VIEWER), '저장한 글에 이미 들어 있다');
  // 설치한 플러그인의 파일을 바꿔도 저장한 파일은 그대로이고, 새 저장은 논리의 sha256 과 달라 거절한다
  const file = path.join(one.dir!, 'ui/viewer.js');
  fs.writeFileSync(file, 'changed();');
  try {
    assert.equal((await download(doc, saved.output)).toString('utf8'), html);
    const again = await save(doc, 'html');
    assert.deepEqual([again.ok, again.error], [false, 'PLUGIN_FAILURE'], JSON.stringify(again));
    assert.match(again.summary, /different builds/);
  } finally {
    fs.copyFileSync(path.join(changing.dir!, 'ui/viewer.js'), file);
  }
  assert.equal((await api(`/api/documents/${doc}/outputs`)).outputs.length, 1, '거절한 저장은 남지 않는다');
});

test('10MB 를 넘는 글은 작업 폴더에 쓰고 다시 만들 글을 blob 으로 둔다. 내려받기, 폴더의 파일을 지운 뒤의 내려받기, [다시 만들기], 내보내고 가져온 것이 모두 같은 바이트다', async () => {
  const fill = 8 * MB - 64 * 1024;
  const doc = await work(big, [`fill:${fill}`]);
  const saved = await save(doc, 'html');
  assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 500));
  assert.ok(saved.bytes > 12.9 * MB, `논리의 글 8MB 가까이와 고정 파일 5MB 가까이 (${saved.bytes})`);
  assert.equal(saved.path, 'aic-screens/aic.fixture-bundle-big/p1/page.html');
  const row = (await outputRow(doc, saved.output))!;
  assert.equal(row.path, saved.path);
  const file = path.join(dir, 'works', doc, ...saved.path.split('/'));
  const bytes = fs.readFileSync(file);
  assert.equal(bytes.length, saved.bytes);
  assert.deepEqual(scriptsOf(bytes.toString('utf8')), [BIG_VIEWER]);
  assert.ok((await download(doc, saved.output)).equals(bytes));
  // 파일을 가리키지 않는 글이라 blob 이 곧 파일이다. SQLite 가 13MB blob 을 그대로 돌려준다
  assert.ok((await blob(doc, row.remake!.text))!.equals(bytes));
  // 작업 하나 내보내기와 가져오기(zip 의 work.sqlite 와 outputs/)
  const zip = path.join(dir, 'work.zip');
  const res = await fetch(`${server.url}/api/documents/${doc}/export?bundle=1`, { headers: headers() });
  assert.equal(res.status, 200);
  fs.writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
  assert.ok((await readZipEntry(zip, 'outputs/page.html')).equals(bytes), '묶음의 outputs/ 에도 같은 파일이다');
  const sqlite = path.join(dir, 'one.sqlite');
  await exportWork(storage, doc, sqlite);
  // 폴더의 파일을 지워도 기록으로 다시 만든다
  fs.rmSync(file);
  assert.ok((await download(doc, saved.output)).equals(bytes));
  assert.equal((await api(`/api/documents/${doc}/folder`)).mismatches[0].state, 'missing');
  const remade = await api(`/api/documents/${doc}/folder/resolve`, { kind: 'output', id: saved.output, action: 'remake' });
  assert.equal(remade.ok, true, JSON.stringify(remade));
  assert.ok(fs.readFileSync(file).equals(bytes));
  const other = await openStorage(`sqlite:${path.join(dir, 'other.sqlite')}`);
  try {
    await new Auth(other).ensureDefaults();
    const back = await importStorage(other, sqlite);
    const engine = new Engine(other, runner, new Map([[big.manifest.id, big]]));
    const got = await new ConceptScreens(engine, new Reads(engine)).outputFile({ documentId: back.works[0].id, participant: HUMAN_ID, tool: { name: 'host' } }, saved.output);
    assert.ok(got && Buffer.isBuffer(got.body) && got.body.equals(bytes), '폴더가 없는 다른 저장소에서도 기록으로 같은 파일을 만든다');
  } finally {
    await other.close();
  }
});

test('작업 파일을 가리키는 10MB 넘는 글: 폴더에는 합친 파일을 쓰고 blob 에는 합치기 전의 글을 둔다. 폴더의 파일이 없어도 같은 바이트로 다시 만든다', async () => {
  const doc = await work(big, [`fill:${6 * MB}`]);
  const photo = path.join(dir, 'photo-large.png');
  const png = encodePng(16, 16, { color: [7, 8, 9, 255] });
  fs.writeFileSync(photo, png);
  const added = await call('add_file', { document: doc, path: photo });
  await notesTo(doc, [added.file.id]);
  const saved = await save(doc, 'html');
  assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 500));
  const file = path.join(dir, 'works', doc, ...saved.path.split('/'));
  const bytes = fs.readFileSync(file);
  assert.ok(bytes.includes(`src="data:image/png;base64,${png.toString('base64')}"`));
  const row = (await outputRow(doc, saved.output))!;
  const text = (await blob(doc, row.remake!.text))!;
  assert.ok(text.includes('src="asset:f3"') && text.length < bytes.length);
  assert.deepEqual(row.assets?.map((a) => [a.key, a.file]), [['f3', added.file.id]]);
  fs.rmSync(file);
  assert.ok((await download(doc, saved.output)).equals(bytes));
});

test('다른 화면을 넣는 쪽: 쪽의 스크립트와 부분의 스크립트가 저마다 자기 플러그인의 파일이고, 같은 플러그인의 부분 둘은 스크립트 하나를 함께 쓴다', async () => {
  const doc = await work(one, []);
  const a = await screen(doc, two, ['A']);
  const b = await screen(doc, two, ['B', 'C']);
  await notesTo(doc, [a, b, 'asset:viewer stays']);
  const saved = await call('save_output', { document: doc, instance: 'p1', format: 'html' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const html = (await download(doc, saved.output)).toString('utf8');
  // 키는 둘 다 viewer 다. 부분의 것은 부분의 플러그인의 파일이고, 쪽의 것은 쪽의 플러그인의 파일이다
  assert.deepEqual(scriptsOf(html), [VIEWER_TWO, VIEWER]);
  assert.equal([...html.matchAll(/<section data-aic-part="aic\.fixture-bundle-two"/g)].length, 2);
  assert.ok(html.includes('<p>asset:viewer stays</p>'));
  assert.ok(!html.includes('without the screens'));
});

/** 잘못 낸 출력을 코어가 거르는지. 플러그인 하나로 작업을 만들고 화면의 저장을 부른다(메모리의 SQLite, 작업 폴더 없음). */
async function attempt(plugins: LoadedPlugin[], format: string, notes: string[] = [], file = false) {
  const st = await openStorage('sqlite::memory:');
  try {
    await new Auth(st).ensureDefaults();
    const engine = new Engine(st, runner, new Map(plugins.map((p) => [p.manifest.id, p])));
    const concepts = new ConceptScreens(engine, new Reads(engine));
    const who = { documentId: '', participant: AI_ID, tool: { name: 'test' } };
    const made = await engine.createDocument(who, { title: 't', plugin: plugins[0].manifest.id });
    const ctx = { ...who, documentId: made.documentId };
    const last = async () => st.transaction(made.documentId, async (tx) => (await tx.latestRevision())!);
    for (const p of plugins.slice(1)) {
      const r = await engine.addInstance(ctx, { requestId: rid(), base: await last(), package: p.manifest.id, title: 'x' });
      assert.equal(r.ok, true, JSON.stringify(r));
    }
    const all = [...notes];
    if (file) {
      const photo = path.join(dir, 'small.png');
      fs.writeFileSync(photo, encodePng(4, 4, { color: [9, 9, 9, 255] }));
      all.push((await new WorkFiles(engine, new Reads(engine)).addLocal(ctx, photo, undefined)).file.id);
    }
    if (all.length) {
      const r = await engine.apply(ctx, { requestId: rid(), base: await last(), instance: 'p1', steps: all.map((text) => ({ op: 'note.add', input: { text } })) });
      assert.equal(r.ok, true, JSON.stringify(r));
    }
    const human = { documentId: made.documentId, participant: HUMAN_ID, tool: { name: 'host' } };
    const out = await concepts.saveOutput(human, null, { base: await last(), format, ...(format === 'png' ? { size: 16 } : {}) });
    const left = (await concepts.listOutputs(human)).length;
    return { out: out as unknown as { ok: boolean; error?: string; reason?: string; summary: string; output?: string }, left, concepts, human, engine };
  } finally {
    await st.close();
  }
}

test('bundle 의 거절: 어느 것이든 아무것도 저장하지 않고 까닭을 알린다', async () => {
  const wrap = (change: string) => `var made0 = globalThis.__aicPlugin.renderOutput; globalThis.__aicPlugin.renderOutput = function (s, req) { var r = made0(s, req); if (req.format === 'html' && r.ok) { ${change} } return r; };`;
  const good = { viewer: VIEWER };
  const cases: Array<[string, Parameters<typeof bundleFixture>[1], string, RegExp, { format?: string; notes?: string[]; file?: boolean }?]> = [
    ['논리와 다른 빌드의 파일', { ...good, hash: scriptSha('old') }, 'PLUGIN_FAILURE', /The sha256 of ui\/viewer\.js of aic\.fixture-bundle is not in the Content-Security-Policy.*different builds/],
    ['없는 파일', { viewer: null }, 'PLUGIN_FAILURE', /ui\/viewer\.js of aic\.fixture-bundle, which the output names as asset viewer, is not in the folder/],
    ['폴더가 없는 플러그인', { ...good, dir: false }, 'PLUGIN_FAILURE', /is not in the folder of the installed plugin/],
    ['UTF-8 이 아닌 파일', { viewer: Buffer.from([0x61, 0xff]) }, 'PLUGIN_FAILURE', /is not UTF-8 text/],
    ['스크립트를 끝내는 글', { viewer: 'a("</script>")' }, 'PLUGIN_FAILURE', /contains <\/script/],
    ['CR 줄 끝', { viewer: 'a();\r\n' }, 'PLUGIN_FAILURE', /CR line ending/],
    ['자리가 없음', { ...good, code: wrap("r.content = r.content.replace('<script>asset:viewer</script>', '<p>asset:viewer</p>');") }, 'PLUGIN_FAILURE', /has no <script>asset:viewer<\/script>/],
    ['자리가 둘', { ...good, code: wrap("r.content += '<script>asset:viewer</script>';") }, 'PLUGIN_FAILURE', /more than once/],
    ['CSP 가 없음', { ...good, code: wrap("r.content = r.content.replace(/<meta http-equiv[^>]*>/, '');") }, 'PLUGIN_FAILURE', /no Content-Security-Policy meta/],
    ['ui/ 밖의 파일', { ...good, code: wrap("r.assets[0].bundle = 'logic.js';") }, 'PLUGIN_FAILURE', /must be a \.js file directly under ui\//],
    ['위로 나가는 경로', { ...good, code: wrap("r.assets[0].bundle = 'ui/../logic.js';") }, 'PLUGIN_FAILURE', /must be a \.js file directly under ui\//],
    ['.js 가 아님', { ...good, code: wrap("r.assets[0].bundle = 'ui/index.html';") }, 'PLUGIN_FAILURE', /must be a \.js file directly under ui\//],
    ['키의 모양', { ...good, code: wrap("r.assets[0].key = 'a b';") }, 'PLUGIN_FAILURE', /An assets key \(a b\)/],
    ['겹친 키', { ...good, code: wrap("r.assets.push({ key: 'viewer', present: true });") }, 'PLUGIN_FAILURE', /have key viewer twice/],
    ['파일과 겹친 키', { ...good, code: wrap("r.assets.push({ key: 'viewer', file: 'file-1' });") }, 'PLUGIN_FAILURE', /have key viewer twice/],
    ['file 과 bundle 을 함께', { ...good, code: wrap("r.assets[0].file = 'file-1';") }, 'PLUGIN_FAILURE', /both file and bundle/],
    ['파일의 글에 든 작업 파일 키', { viewer: 'var a = "asset:f2";' }, 'PLUGIN_FAILURE', /contains asset:f2, a file key of this output/, { file: true }],
    ['svg 의 bundle', { ...good, code: "var made1 = globalThis.__aicPlugin.renderOutput; globalThis.__aicPlugin.renderOutput = function (s, req) { return Object.assign(made1(s, req), { assets: [{ key: 'viewer', bundle: 'ui/viewer.js' }] }); };" }, 'PLUGIN_FAILURE', /goes only in an HTML output, not in svg/, { format: 'svg' }],
    ['png 의 bundle', { ...good, code: "var made1 = globalThis.__aicPlugin.renderOutput; globalThis.__aicPlugin.renderOutput = function (s, req) { return Object.assign(made1(s, req), { assets: [{ key: 'viewer', bundle: 'ui/viewer.js' }] }); };" }, 'PLUGIN_FAILURE', /goes only in an HTML output, not in svg/, { format: 'png' }],
  ];
  for (const [name, o, error, text, more] of cases) {
    const { out, left } = await attempt([bundleFixture(dir, o)], more?.format ?? 'html', more?.notes ?? [], more?.file ?? false);
    assert.deepEqual([out.ok, out.error], [false, error], `${name}: ${JSON.stringify(out)}`);
    assert.match(out.summary, text, name);
    assert.equal(left, 0, `${name}: 아무것도 남지 않는다`);
  }
  // 폴더 밖을 가리키는 ui/(Windows 는 관리자 권한이 없어도 되는 접합점)
  const linked = bundleFixture(dir, { viewer: VIEWER });
  const outside = fs.mkdtempSync(path.join(dir, 'outside-'));
  fs.writeFileSync(path.join(outside, 'viewer.js'), VIEWER);
  fs.rmSync(path.join(linked.dir!, 'ui'), { recursive: true });
  fs.symlinkSync(outside, path.join(linked.dir!, 'ui'), process.platform === 'win32' ? 'junction' : 'dir');
  const out = await attempt([linked], 'html');
  assert.deepEqual([out.out.ok, out.left], [false, 0]);
  assert.match(out.out.summary, /is not in the folder of the installed plugin/);
});

test('renderPart 와 쪽의 bundle 의 거절: 어느 화면인지 알리고 아무것도 저장하지 않는다', async () => {
  const part = (change: string) => `var part0 = globalThis.__aicPlugin.renderPart; globalThis.__aicPlugin.renderPart = function (s, req) { var r = part0(s, req); ${change} return r; };`;
  const cases: Array<[string, Parameters<typeof bundleFixture>[1], RegExp]> = [
    ['다른 빌드', { viewer: VIEWER_TWO, hash: scriptSha('old') }, /The sha256 of ui\/viewer\.js of aic\.two is not the hash of the part aic\.two gave for screen p2\. .*different builds/],
    ['없는 파일', { viewer: null }, /ui\/viewer\.js of aic\.two, which the output names as asset viewer, is not in the folder/],
    ['작업 파일', { viewer: VIEWER_TWO, code: part("r.assets.push({ key: 'f1', file: 'file-1' });") }, /The part aic\.two gave for screen p2 names work files in assets \(f1\)/],
    ['쓰지 않은 파일', { viewer: VIEWER_TWO, code: part("r.part.script = 'go();';") }, /The part aic\.two gave for screen p2 names ui\/viewer\.js of aic\.two as asset viewer, but its script is not asset:viewer/],
    ['밝히지 않은 파일', { viewer: VIEWER_TWO, code: part('delete r.assets;') }, /The script of the part aic\.two gave for screen p2 does not match its sha256/],
    ['쪽의 작업 파일 키', { viewer: 'var a = "asset:f3";' }, /The script of aic\.two has asset:f3, a file key of this page/],
  ];
  for (const [name, o, text] of cases) {
    const { out, left } = await attempt([one, bundleFixture(dir, { id: 'aic.two', ...o })], 'html', ['p2'], true);
    assert.deepEqual([out.ok, out.error], [false, 'PLUGIN_FAILURE'], `${name}: ${JSON.stringify(out)}`);
    assert.match(out.summary, text, name);
    assert.equal(left, 0, name);
  }
  const page = await attempt([bundleFixture(dir, { viewer: VIEWER, hash: scriptSha('old') }), two], 'html', ['p2']);
  assert.equal(page.out.error, 'PLUGIN_FAILURE');
  assert.match(page.out.summary, /is not the hash of the page\. .*different builds/);
});

test('readContent 의 assets 에는 bundle 을 쓰지 못한다', async () => {
  const st = await openStorage('sqlite::memory:');
  try {
    await new Auth(st).ensureDefaults();
    const plugin = bundleFixture(dir, { viewer: VIEWER, code: "globalThis.__aicPlugin.readContent = function () { return { parts: [{ type: 'text', text: 'a' }], assets: [{ key: 'viewer', bundle: 'ui/viewer.js' }] }; };" });
    const engine = new Engine(st, runner, new Map([[plugin.manifest.id, plugin]]));
    const made = await engine.createDocument({ participant: AI_ID, tool: { name: 'test' } }, { title: 't', plugin: plugin.manifest.id });
    await assert.rejects(new ConceptScreens(engine, new Reads(engine)).readContent({ documentId: made.documentId, participant: AI_ID, tool: { name: 'test' } }, {}), /goes only in an HTML output, not in readContent/);
  } finally {
    await st.close();
  }
});

test('파일을 합치지 않는 출력도 100MB 를 넘으면 저장하지 않는다', async () => {
  // 설치 묶음은 5MB 까지지만 손으로 둔 폴더의 파일에는 한도가 없다. 저장하는 글의 한도는 checkMergedSize 하나다
  const { out, left } = await attempt([bundleFixture(dir, { viewer: `/* ${'v'.repeat(MAX_MERGED_HTML_BYTES)} */` })], 'html');
  assert.deepEqual([out.ok, out.error, out.reason], [false, 'RESOURCE_LIMIT', 'merged_too_large'], JSON.stringify(out).slice(0, 500));
  assert.match(out.summary, /^The output is 100(\.0)? ?MB \(\d+ bytes\), over the limit of .* so it was not made\. .*reliably$/);
  assert.equal(left, 0);
});
