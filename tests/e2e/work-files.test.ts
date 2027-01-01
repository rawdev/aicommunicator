// 작업의 파일(rawdev 2026-11-25 "2번으로 하자", "그림뿐만 아니라 모든 파일에 대해서 가능해야해", "플러그인을 통해서 읽게 해줘", "뺄때 삭제를
// 물어봐")의 끝에서 끝까지. 사람은 실제 호스트 API 로 올리고 읽고 지우며, AI 는 MCP 로 플러그인이 보이는 것만 읽는다. 파일을 쓰는 플러그인은
// 시험용 패키지(tests/fixtures/file-fixture.ts)다. 큰 파일의 기준은 낮춰(64KB) 10MB 짜리 파일 없이 본다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { layout } from '../../packages/cli/src/paths.ts';
import { stopPngRenderer } from '../../packages/core/src/render/png.ts';
import { SqlDocTx } from '../../packages/core/src/store/sql.ts';
import { runner } from '../conformance/helpers.ts';
import { fileFixture } from '../fixtures/file-fixture.ts';
import { encodeJpeg, encodePng, WEBP_1X1 } from '../fixtures/image-encode.ts';
import { decodePng } from '../fixtures/png-decode.ts';

const LARGE = 64 * 1024;
let storage: Storage;
let server: CoreServer;
let engine: Engine;
let aiKey: string;
let humanKey: string;
let dataDir: string;
let n = 0;
const rid = () => `wf-${(n += 1)}`;
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

before(async () => {
  // 파일 SQLite 저장소. 큰 원본이 파일 옆의 large-files 폴더에 드는지 본다
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-work-files-'));
  storage = await openStorage(`sqlite:${path.join(dataDir, 'aic.sqlite')}`);
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([fileFixture].map((p) => [p.manifest.id, p]));
  engine = new Engine(storage, runner, plugins);
  engine.fileLimits = { ...engine.fileLimits, largeBytes: LARGE };
  server = await startCoreServer({ engine, auth, plugins, port: 0 });
});

after(async () => {
  await server.close();
  await storage.close();
  stopPngRenderer();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const auth = (key = humanKey) => ({ authorization: `Bearer ${key}` });
const api = async (p: string, body?: unknown, key = humanKey) =>
  (await fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...auth(key), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })).json();
const upload = async (doc: string, name: string, bytes: Buffer | string, key = humanKey) => {
  const res = await fetch(`${server.url}/api/documents/${doc}/files?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { ...auth(key), 'content-type': 'application/octet-stream' }, body: typeof bytes === 'string' ? bytes : new Uint8Array(bytes) });
  return res.status === 200 ? res.json() : { status: res.status, ...(await res.json()) };
};
const fileRes = (doc: string, id: string, query = '', key = humanKey) => fetch(`${server.url}/api/documents/${doc}/files/${id}${query}`, { headers: auth(key) });
const list = async (doc: string) => (await api(`/api/documents/${doc}/files`)).files as Array<Record<string, unknown>>;
const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;
const notes = async (doc: string) => ((await api(`/api/documents/${doc}/concept`)).body as { notes: Array<{ id: string; text: string }> }).notes;
async function op(doc: string, steps: unknown[], key = humanKey) {
  const out = await api(`/api/documents/${doc}/operations`, { requestId: rid(), base: await latestOf(doc), steps }, key);
  assert.equal(out.ok, true, JSON.stringify(out));
  return out;
}
async function work(title: string): Promise<string> {
  const made = await api('/api/documents', { title, plugin: 'aic.fixture-files' });
  assert.ok(made.documentId, JSON.stringify(made));
  return made.documentId as string;
}
async function connect() {
  const client = new Client({ name: 'files-ai', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  return client;
}
type Content = Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
const callRaw = async (c: Client, tool: string, args: Record<string, unknown>) => (await c.callTool({ name: tool, arguments: args })) as { content: Content };
/** AI 의 갈래에 사람의 변경을 합친다(steps 를 비운 조작). AI 는 그 뒤에 사람이 만든 쪽지를 본다. */
async function aiMerge(doc: string) {
  const out = await engine.apply({ documentId: doc, participant: AI_ID, tool: { name: 'test' } }, { requestId: rid(), base: await latestOf(doc), steps: [] });
  assert.equal(out.ok, true, JSON.stringify(out));
}

/** 그 작업의 알림 연결에서 file 알림을 모은다. */
function fileEvents(doc: string) {
  const ctl = new AbortController();
  const seen: string[] = [];
  const done = (async () => {
    const res = await fetch(`${server.url}/api/documents/${doc}/events`, { headers: auth(), signal: ctl.signal });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      buf += dec.decode(value, { stream: true });
      for (const m of buf.matchAll(/event: file\ndata: (\S+)/g)) seen.push(m[1]);
      buf = buf.slice(buf.lastIndexOf('\n\n') + 2);
    }
  })().catch(() => undefined);
  return { seen, stop: () => ctl.abort(), done };
}
const until = async (fn: () => Promise<boolean> | boolean, what: string) => {
  for (let i = 0; i < 100; i += 1) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`기다리다 끝남: ${what}`);
};

test('받기: 형식은 내용으로 가린다. 그림, 글(UTF-8, UTF-16, EUC-KR), 모르는 파일, PDF, 이름이 .txt 인 SVG, 같은 바이트는 같은 파일', async () => {
  const doc = await work('받기');
  const png = await upload(doc, 'C:\\폴더\\사진.PNG', encodePng(2000, 1000, { color: [0, 0, 255, 255] }));
  assert.equal(png.ok, true, JSON.stringify(png));
  assert.deepEqual({ ...png.file, createdAt: undefined }, {
    id: 'file-1',
    kind: 'image',
    mediaType: 'image/png',
    encoding: null,
    bytes: png.file.bytes,
    fileName: '사진.png',
    large: false,
    width: 2000,
    height: 1000,
    reduced: 'image',
    original: true,
    originalRemovedAt: null,
    createdAt: undefined,
    // 원본이 있는 곳(work-folder.md 4절 2번). 이 시험의 엔진은 작업 폴더를 쓰지 않는다
    location: 'db',
  });
  const jpg = (await upload(doc, 'a.jpeg', encodeJpeg(800, 600))).file;
  assert.deepEqual([jpg.kind, jpg.mediaType, jpg.width, jpg.height, jpg.reduced, jpg.fileName], ['image', 'image/jpeg', 800, 600, null, 'a.jpeg']);
  const webp = (await upload(doc, 'w.webp', WEBP_1X1)).file;
  assert.deepEqual([webp.kind, webp.mediaType, webp.width], ['image', 'image/webp', 1]);
  const svg = (await upload(doc, 'note.txt', '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="10"><style>@keyframes a { to { opacity: 0 } }</style></svg>')).file;
  assert.deepEqual([svg.kind, svg.mediaType, svg.width, svg.height, svg.reduced], ['image', 'image/svg+xml', 30, 10, null], '이름이 .txt 여도 내용이 SVG 면 SVG 다');
  const badSvg = await upload(doc, 'note.txt', '<svg xmlns="http://www.w3.org/2000/svg" width="3" height="3"><rect onload="x()"/></svg>');
  assert.deepEqual([badSvg.ok, badSvg.error, badSvg.reason], [false, 'INVALID_INPUT', 'svg_event'], 'SVG 검사는 이름과 상관없다');
  const csv = (await upload(doc, 'table.csv', 'a,b\n1,2\n')).file;
  assert.deepEqual([csv.kind, csv.mediaType, csv.encoding, csv.reduced], ['text', 'text/csv; charset=utf-8', 'utf-8', null]);
  const utf16 = (await upload(doc, 'u16.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('유니코드 글', 'utf16le')]))).file;
  assert.deepEqual([utf16.kind, utf16.encoding], ['text', 'utf-16le']);
  const euc = (await upload(doc, 'euc.txt', Buffer.from([0xc7, 0xd1, 0xb1, 0xdb, 0x20, 0xb1, 0xdb]))).file;
  assert.deepEqual([euc.kind, euc.encoding, euc.mediaType], ['text', 'euc-kr', 'text/plain; charset=euc-kr']);
  // 읽기: 짧은 글은 원본이 줄인 모양이고 화면에는 UTF-8 로 준다
  assert.equal(await (await fileRes(doc, euc.id, '?reduced=1')).text(), '한글 글');
  assert.equal(await (await fileRes(doc, utf16.id, '?reduced=1')).text(), '유니코드 글');
  const bin = Buffer.alloc(3000);
  for (let i = 0; i < bin.length; i += 1) bin[i] = (i * 7919) % 256;
  const other = (await upload(doc, 'data.xyz', bin)).file;
  assert.deepEqual([other.kind, other.mediaType, other.reduced, other.width], ['other', 'application/octet-stream', null, undefined]);
  const zip = (await upload(doc, 'b.zip', Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), bin]))).file;
  assert.equal(zip.mediaType, 'application/zip');
  const pdf = (await upload(doc, 'doc.bin', Buffer.concat([Buffer.from('%PDF-1.7\n'), bin]))).file;
  assert.deepEqual([pdf.kind, pdf.mediaType], ['other', 'application/pdf'], 'PDF 는 내용으로 가리고 지금은 other 다');
  const brokenPng = encodePng(10, 10);
  brokenPng.write('XXXX', 12, 'latin1');
  assert.deepEqual([(await upload(doc, 'x.png', brokenPng)).file.kind], ['other'], '크기를 읽지 못하는 그림은 모르는 파일로 받는다');
  // 같은 바이트는 같은 파일이다
  const again = await upload(doc, 'other-name.png', encodePng(2000, 1000, { color: [0, 0, 255, 255] }));
  assert.deepEqual([again.file.id, again.existed], ['file-1', true]);
  // 원본과 줄인 그림
  const orig = await fileRes(doc, 'file-1');
  assert.equal(orig.headers.get('content-type'), 'image/png');
  assert.equal(orig.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(orig.headers.get('cache-control'), 'no-store');
  assert.match(orig.headers.get('content-security-policy') ?? '', /sandbox/);
  assert.deepEqual([orig.headers.get('x-aic-width'), orig.headers.get('x-aic-height'), orig.headers.get('x-aic-reduced')], ['2000', '1000', '']);
  assert.equal(decodePng(Buffer.from(await orig.arrayBuffer())).width, 2000);
  const red = await fileRes(doc, 'file-1', '?reduced=1');
  assert.equal(red.headers.get('x-aic-reduced'), 'image');
  const r = decodePng(Buffer.from(await red.arrayBuffer()));
  assert.deepEqual([r.width, r.height, ...r.rgba(5, 5)], [1024, 512, 0, 0, 255, 255]);
  // 카드는 그림이 아닌 파일을 보이는 SVG 다
  const card = await fileRes(doc, `${other.id}/card`);
  assert.equal(card.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  assert.match(await card.text(), /data\.xyz/);
  assert.equal((await fileRes(doc, 'file-99')).status, 404);
  assert.equal((await fileRes(doc, '../x')).status, 404);
});

test('사람 키로만: AI 키는 목록, 올리기, 읽기, 카드, 지우기, 남기기 모두 403 이다', async () => {
  const doc = await work('AI 거절');
  await upload(doc, 'a.png', encodePng(4, 4));
  assert.equal((await upload(doc, 'b.png', encodePng(5, 5), aiKey)).status, 403);
  for (const p of ['', '/file-1', '/file-1/card']) assert.equal((await fetch(`${server.url}/api/documents/${doc}/files${p}`, { headers: auth(aiKey) })).status, 403, p);
  for (const p of ['/file-1/remove', '/file-1/keep']) assert.equal((await fetch(`${server.url}/api/documents/${doc}/files${p}`, { method: 'POST', headers: auth(aiKey) })).status, 403, p);
});

test('한도: 한 파일의 한도를 넘으면 거절하고, SVG 는 SVG 한도를 넘으면 거절한다', async () => {
  const doc = await work('한도');
  const saved = { ...engine.fileLimits };
  try {
    engine.fileLimits = { ...saved, maxBytes: 5000, svgMaxBytes: 200 };
    const big = await upload(doc, 'big.bin', Buffer.alloc(6000, 1));
    assert.deepEqual([big.ok, big.error], [false, 'RESOURCE_LIMIT']);
    const svg = await upload(doc, 's.svg', `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1">${'<g/>'.repeat(100)}</svg>`);
    assert.deepEqual([svg.ok, svg.error, svg.reason], [false, 'RESOURCE_LIMIT', 'svg_too_large']);
    assert.deepEqual(await list(doc), []);
  } finally {
    engine.fileLimits = saved;
  }
});

test('줄인 모양이 없는 큰 파일은 ?reduced=1 에 원본을 보내지 않고 404 다. reduced 없이 읽으면 원본을 흘려 준다', async () => {
  const doc = await work('큰 모르는 파일');
  const big = Buffer.alloc(LARGE + 5000);
  for (let i = 0; i < big.length; i += 1) big[i] = (i * 131) % 256;
  big[0] = 0;
  const f = (await upload(doc, 'data.xyz', big)).file;
  assert.deepEqual([f.kind, f.large, f.reduced], ['other', true, null]);
  const reduced = await fileRes(doc, f.id, '?reduced=1');
  assert.equal(reduced.status, 404, '큰 원본은 줄인 모양 대신 보내지 않는다');
  await reduced.body?.cancel();
  const original = await fileRes(doc, f.id);
  assert.equal(original.status, 200);
  assert.ok(Buffer.from(await original.arrayBuffer()).equals(big));
});

test('작은 파일과 큰 파일: 작은 원본은 blob 에, 큰 원본은 blob 이 아니라 SQLite 파일 옆의 large-files 폴더에 든다', async () => {
  const doc = await work('크기');
  const small = encodePng(64, 64, { noise: true, level: 0 });
  assert.ok(small.length < LARGE);
  const large = encodePng(300, 200, { noise: true, level: 0 });
  assert.ok(large.length > LARGE);
  const s = (await upload(doc, 's.png', small)).file;
  const l = (await upload(doc, 'l.png', large)).file;
  assert.deepEqual([s.large, l.large, l.reduced], [false, true, 'image'], '큰 그림은 변이 짧아도 줄인 그림이 있다');
  await storage.transaction(doc, async (tx) => {
    assert.ok((await tx.blobBytes(sha(small)))?.equals(small));
    assert.equal(await tx.blobBytes(sha(large)), null, '큰 원본은 history 의 blob 에 없다');
  });
  assert.equal(await storage.hasLargeFile(doc, sha(large)), true);
  assert.ok(fs.existsSync(path.join(dataDir, 'large-files', `${sha(large)}.png`)));
  assert.ok(Buffer.from(await (await fileRes(doc, l.id)).arrayBuffer()).equals(large), '원본을 흘려 내준다');
});

test('플러그인이 보이는 것: 읽기, 선택 설명, 출력이 그 인스턴스의 record 가 가리키는 파일의 사실과 줄인 글을 받는다. AI 는 파일을 직접 읽지 않는다', async () => {
  const doc = await work('플러그인 사실');
  const text = '첫 줄\n'.repeat(8000);
  const t = (await upload(doc, '긴 글.md', text)).file;
  assert.deepEqual([t.kind, t.mediaType, t.reduced], ['text', 'text/markdown; charset=utf-8', 'text']);
  const p = (await upload(doc, 'p.png', encodePng(20, 10))).file;
  // 가리키지 않으면 칸이 없다
  const ai = await connect();
  const before = (await callRaw(ai, 'read_concept', { document: doc })).content[0].text!;
  assert.doesNotMatch(before, /FILES/);
  await op(doc, [{ op: 'note.add', input: { text: t.id } }, { op: 'note.add', input: { text: p.id } }]);
  await aiMerge(doc);
  const read = (await callRaw(ai, 'read_concept', { document: doc })).content[0].text!;
  const files = JSON.parse(/FILES (.*)/.exec(read)![1]) as Record<string, Record<string, unknown>>;
  assert.deepEqual(Object.keys(files), [t.id, p.id]);
  assert.equal(files[t.id].text, text.slice(0, 20_000), '줄인 글은 처음 2만 자다');
  assert.deepEqual({ ...files[p.id] }, { kind: 'image', mediaType: 'image/png', bytes: p.bytes, fileName: 'p.png', large: false, originalRemoved: false, width: 20, height: 10 });
  assert.ok(!JSON.stringify(files).includes('data:'), '바이트와 data: 주소는 건네지 않는다');
  // 작업 파일의 원본을 읽는 MCP 도구는 없다. save_file 은 실행 중인 기록 단계의 허락된 폴더에만 쓴다.
  const tools = (await ai.listTools()).tools.map((x) => x.name);
  assert.deepEqual(tools.filter((x) => /file/.test(x)).sort(), ['add_file', 'save_file', 'sync_file'], tools.join(','));
  const unassigned = await callRaw(ai, 'save_file', { document: doc, request: 'no-task', title: 'p', preview: true });
  assert.equal(JSON.parse(unassigned.content[0].text!).error, 'PERMISSION_DENIED', '담당이 아닌 대화창에서는 추가할 파일의 끝도 읽을 수 없다');
  // 선택 설명과 출력도 같은 사실을 받는다
  const base = await latestOf(doc);
  const sel = await api(`/api/documents/${doc}/concept-selections`, { base, payload: { note: 'k1' }, records: [] });
  assert.equal(sel.ok, true, JSON.stringify(sel));
  const described = (await callRaw(ai, 'read_selection', { document: doc })).content[0].text!;
  assert.match(described, new RegExp(`파일 ${t.id},${p.id}`));
  const saved = await api(`/api/documents/${doc}/outputs`, { base, format: 'html' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const html = await (await fetch(`${server.url}/api/documents/${doc}/outputs/${saved.output}/file`, { headers: auth() })).text();
  assert.match(html, /<title>files=2<\/title>/);
  await ai.close();
});

test('합치기: 저장한 출력은 글과 파일 목록만 두고, 내려받을 때 그림과 글 파일의 원본을 그 형식의 data: 주소로 합친다', async () => {
  const doc = await work('합치기');
  const pic = encodePng(30, 20, { color: [255, 0, 0, 255] });
  const p = (await upload(doc, 'p.png', pic)).file;
  const txt = Buffer.from('글 파일의 내용', 'utf8');
  const t = (await upload(doc, 'note.txt', txt)).file;
  await op(doc, [{ op: 'note.add', input: { text: p.id } }, { op: 'note.add', input: { text: t.id } }]);
  const base = await latestOf(doc);
  const saved = await api(`/api/documents/${doc}/outputs`, { base, format: 'html' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  // 저장한 blob 에는 그림 바이트가 없고 키가 그대로다
  await storage.transaction(doc, async (tx) => {
    const o = (await tx.output(saved.output))!;
    assert.deepEqual(o.assets, [
      { key: 'k1', file: p.id, digest: sha(pic) },
      { key: 'k2', file: t.id, digest: sha(txt) },
    ]);
    const stored = (await tx.blob(o.digest))!;
    assert.match(stored, /asset:k1/);
    assert.ok(!stored.includes(pic.toString('base64')));
    assert.equal(o.bytes, Buffer.byteLength(stored));
  });
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${saved.output}/file`, { headers: auth() });
  const html = await res.text();
  assert.doesNotMatch(html, /asset:/);
  assert.ok(html.includes(`src="data:image/png;base64,${pic.toString('base64')}"`));
  assert.ok(html.includes(`src="data:text/plain;charset=utf-8;base64,${txt.toString('base64')}"`));
  assert.equal(Number(res.headers.get('content-length')), Buffer.byteLength(html));
  assert.equal(res.headers.get('x-aic-reduced'), '0');
  // 파일이 이 작업에 없으면 빠진 자료로 거절한다
  await op(doc, [{ op: 'note.add', input: { text: 'file-77' } }]);
  const missing = await api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'html' });
  assert.deepEqual([missing.ok, missing.error], [false, 'INVALID_STATE']);
  assert.match(missing.summary, /file-77/);
});

test('원본을 지운 큰 그림은 줄인 그림을 합치고 머리글로 알린다. 줄인 모양이 없는 큰 글 파일은 빠진 자료다', async () => {
  const doc = await work('지운 원본 합치기');
  const big = encodePng(300, 200, { color: [0, 255, 0, 255], noise: true, level: 0 });
  const p = (await upload(doc, 'big.png', big)).file;
  const bigText = Buffer.from('x'.repeat(LARGE + 10));
  const t = (await upload(doc, 'big.txt', bigText)).file;
  assert.deepEqual([p.large, t.large, t.reduced], [true, true, 'text']);
  await op(doc, [{ op: 'note.add', input: { text: p.id } }]);
  const first = await api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'html' });
  assert.equal(first.ok, true);
  // 원본을 지우려면 먼저 쓰이지 않아야 한다
  const inUse = await api(`/api/documents/${doc}/files/${p.id}/remove`, {});
  assert.deepEqual([inUse.ok, inUse.error, inUse.reason], [false, 'INVALID_STATE', 'file_in_use']);
  const note = (await notes(doc)).find((x) => x.text === p.id)!;
  await op(doc, [{ op: 'note.remove', input: { note: note.id } }]);
  const removed = await api(`/api/documents/${doc}/files/${p.id}/remove`, {});
  assert.deepEqual([removed.ok, removed.removed], [true, true], JSON.stringify(removed));
  // 저장해 둔 출력을 다시 받으면 줄인 그림이 들어가고 그렇다고 알린다
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${first.output}/file`, { headers: auth() });
  assert.equal(res.headers.get('x-aic-reduced'), '1');
  const html = await res.text();
  const b64 = /src="data:image\/png;base64,([^"]+)"/.exec(html)![1];
  assert.deepEqual([decodePng(Buffer.from(b64, 'base64')).width, decodePng(Buffer.from(b64, 'base64')).height], [300, 200]);
  assert.ok(!html.includes(big.toString('base64').slice(0, 200)));
  // 원본을 지운 큰 글 파일은 합칠 것이 없다
  await op(doc, [{ op: 'note.add', input: { text: t.id } }]);
  await op(doc, [{ op: 'note.remove', input: { note: (await notes(doc)).find((x) => x.text === t.id)!.id } }]);
  assert.equal((await api(`/api/documents/${doc}/files/${t.id}/remove`, {})).removed, true);
  await op(doc, [{ op: 'note.add', input: { text: t.id } }]);
  const refused = await api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'html' });
  assert.deepEqual([refused.ok, refused.error], [false, 'INVALID_STATE']);
  assert.match(refused.summary, /has no original and no reduced picture/);
});

test('지울지 묻기: 사람이나 AI 가 큰 파일의 참조를 빼면 file 알림이 가고 목록이 ask 를 단다. 남기기는 다시 쓰였다 빠질 때까지 묻지 않는다', async () => {
  const doc = await work('묻기');
  const events = fileEvents(doc);
  try {
    const big = encodePng(250, 250, { noise: true, level: 0 });
    const p = (await upload(doc, 'big.png', big)).file;
    const small = (await upload(doc, 'small.png', encodePng(5, 5))).file;
    // 막 올린 파일은 아직 쓰이지 않지만 묻지 않는다. 쓰였다가 빠질 때 묻는다
    let files = await list(doc);
    assert.deepEqual(files.map((f) => [f.id, f.inUse, f.ask]), [[p.id, false, false], [small.id, false, false]]);
    await op(doc, [{ op: 'note.add', input: { text: p.id } }, { op: 'note.add', input: { text: small.id } }]);
    files = await list(doc);
    assert.deepEqual(files.map((f) => [f.id, f.inUse, f.ask]), [[p.id, true, false], [small.id, true, false]]);
    // 사람이 참조를 뺀다
    const seenBefore = events.seen.length;
    await op(doc, [{ op: 'note.remove', input: { note: (await notes(doc)).find((x) => x.text === p.id)!.id } }, { op: 'note.remove', input: { note: (await notes(doc)).find((x) => x.text === small.id)!.id } }]);
    await until(() => events.seen.slice(seenBefore).includes(p.id), '사람의 조작 뒤 file 알림');
    files = await list(doc);
    assert.deepEqual(files.map((f) => [f.id, f.inUse, f.ask]), [[p.id, false, true], [small.id, false, false]], '작은 파일은 묻지 않는다');
    // 남기기: 묻지 않는다
    assert.equal((await api(`/api/documents/${doc}/files/${p.id}/keep`, {})).ok, true);
    assert.equal((await list(doc))[0].ask, false);
    // AI 가 다시 쓰고 빼면 다시 묻는다
    const ai = { documentId: doc, participant: AI_ID, tool: { name: 'test' } };
    const added = await engine.apply(ai, { requestId: rid(), base: await latestOf(doc), steps: [{ op: 'note.add', input: { text: p.id } }] });
    assert.equal(added.ok, true, JSON.stringify(added));
    await until(async () => (await list(doc))[0].inUse === true, 'AI 가 다시 씀');
    // AI 가 더한 쪽지는 AI 의 갈래에 있고 사람의 화면(withOthers)에 보인다. 그래서 쓰인다
    const view = await api(`/api/documents/${doc}/concept`);
    const noteId = (view.withOthers as { notes: Array<{ id: string; text: string }> }).notes.find((x) => x.text === p.id)?.id;
    const seenAi = events.seen.length;
    const removed = await engine.apply(ai, { requestId: rid(), base: await latestOf(doc), steps: [{ op: 'note.remove', input: { note: noteId } }] });
    assert.equal(removed.ok, true, JSON.stringify(removed));
    await until(() => events.seen.slice(seenAi).includes(p.id), 'AI 의 조작 뒤 file 알림');
    await until(async () => (await list(doc))[0].ask === true, 'AI 가 뺀 뒤 다시 묻는다');
    // 지우기: 원본은 보관소에서 없어지고 줄과 줄인 그림은 남는다. 두 번 해도 된다. 작은 파일은 지우지 않는다
    const del = await api(`/api/documents/${doc}/files/${p.id}/remove`, {});
    assert.deepEqual([del.ok, del.removed, del.file.original], [true, true, false], JSON.stringify(del));
    assert.equal(await storage.hasLargeFile(doc, sha(big)), false);
    const twice = await api(`/api/documents/${doc}/files/${p.id}/remove`, {});
    assert.deepEqual([twice.ok, twice.removed, twice.already], [true, true, true]);
    files = await list(doc);
    assert.deepEqual([files[0].original, files[0].ask, files[0].reduced], [false, false, 'image']);
    const reducedRes = await fileRes(doc, p.id);
    assert.deepEqual([reducedRes.status, reducedRes.headers.get('x-aic-original-removed'), reducedRes.headers.get('x-aic-reduced')], [200, '1', 'image'], '원본이 없으면 줄인 그림을 준다');
    const smallDel = await api(`/api/documents/${doc}/files/${small.id}/remove`, {});
    assert.deepEqual([smallDel.ok, smallDel.removed], [true, false]);
    assert.equal((await fileRes(doc, small.id)).status, 200);
    // 같은 바이트를 다시 올리면 원본이 되살아난다
    const back = await upload(doc, 'again.png', big);
    assert.deepEqual([back.file.id, back.existed, back.file.original], [p.id, true, true]);
    assert.equal(await storage.hasLargeFile(doc, sha(big)), true);
  } finally {
    events.stop();
    await events.done;
  }
});

/** note.sized 가 남긴 쪽지(가장 나중 것)를 읽는다. 받은 칸이 없으면 facts 가 undefined 이고 seen 이 null 이다. */
async function sizedNote(doc: string, file: string): Promise<{ facts?: Record<string, unknown> | null; seen: string[] | null; text: string }> {
  const text = (await notes(doc)).filter((x) => x.text.startsWith(`sized ${file} `)).at(-1)?.text;
  assert.ok(text, `sized ${file} 쪽지가 없다`);
  if (text === `sized ${file} nofiles`) return { seen: null, text };
  const m = /^sized \S+ (.*) seen=(.*)$/.exec(text)!;
  return { facts: JSON.parse(m[1]) as Record<string, unknown> | null, seen: m[2].split(','), text };
}

/** fn 동안 plan 에 건넬 파일 사실을 만들려고 파일 표를 읽은 횟수(engine.ts 의 planFiles 에서 부른 tx.workFiles). 다른 곳(afterCommit 등)의 읽기는 세지 않는다. */
async function planTableReads(fn: () => Promise<void>): Promise<number> {
  const proto = SqlDocTx.prototype as unknown as { workFiles: (...a: unknown[]) => Promise<unknown> };
  const original = proto.workFiles;
  let reads = 0;
  proto.workFiles = function (this: unknown, ...a: unknown[]) {
    if (new Error().stack?.includes('planFiles')) reads += 1;
    return original.apply(this, a);
  };
  try {
    await fn();
  } finally {
    proto.workFiles = original;
  }
  return reads;
}

test('plan 이 파일의 사실을 받는다: 그 인스턴스의 후보 record 와 조작 입력이 글 값 전체로 가리키는 파일만이고, 글 파일의 글은 없다. 파일 표는 한 요청에 한 번만 읽는다', async () => {
  const doc = await work('plan 의 파일');
  const a = (await upload(doc, 'a.png', encodePng(30, 20))).file;
  const b = (await upload(doc, 'b.png', encodePng(7, 9))).file;
  const t = (await upload(doc, 't.md', '# 비밀 글\n본문입니다')).file;
  // 입력의 파일 id 로 그림의 크기를 안다. 입력에도 record 에도 없는 b 와 t 는 들지 않는다
  await op(doc, [{ op: 'note.sized', input: { file: a.id } }]);
  let got = await sizedNote(doc, a.id);
  assert.deepEqual(got.seen, [a.id]);
  assert.deepEqual(got.facts, { kind: 'image', mediaType: 'image/png', bytes: a.bytes, fileName: 'a.png', large: false, originalRemoved: false, width: 30, height: 20 });
  // 글 값 전체가 아닌 file-2(더 긴 글 안)와 객체의 열쇠는 가리키지 않는다
  await op(doc, [{ op: 'note.sized', input: { file: a.id, note: `see ${b.id}`, [b.id]: 1 } }]);
  assert.deepEqual((await sizedNote(doc, a.id)).seen, [a.id]);
  // record 가 가리키는 글 파일: 사실만 있고 글(text, textOmitted)은 없다
  await op(doc, [{ op: 'note.add', input: { text: t.id } }]);
  await op(doc, [{ op: 'note.sized', input: { file: t.id } }]);
  got = await sizedNote(doc, t.id);
  assert.deepEqual(got.seen, [t.id]);
  assert.deepEqual(Object.keys(got.facts!).sort(), ['bytes', 'fileName', 'kind', 'large', 'mediaType', 'originalRemoved']);
  assert.doesNotMatch(got.text, /비밀 글|본문입니다/);
  // 같은 요청의 앞 조작이 더한 record 도 가리킨다. 없는 파일 id 는 빠진다. 파일 표는 요청 하나에 한 번만 읽는다
  const reads = await planTableReads(async () => {
    await op(doc, [{ op: 'note.add', input: { text: b.id } }, { op: 'note.sized', input: { file: 'file-99' } }, { op: 'note.sized', input: { file: a.id } }]);
  });
  assert.equal(reads, 1, '파일 표는 요청 하나에 한 번만 읽는다');
  got = await sizedNote(doc, 'file-99');
  assert.deepEqual([got.seen, got.facts], [[b.id, t.id], null]);
  assert.deepEqual((await sizedNote(doc, a.id)).seen, [a.id, b.id, t.id]);
  // 지운 record 는 가리키지 않는다(같은 요청 안에서도)
  const tNote = (await notes(doc)).find((x) => x.text === t.id)!;
  await op(doc, [{ op: 'note.remove', input: { note: tNote.id } }, { op: 'note.sized', input: { file: 'file-98' } }]);
  assert.deepEqual((await sizedNote(doc, 'file-98')).seen, [b.id]);
});

test('plan 의 파일: 가리키는 파일이 없으면 files 칸이 없고 파일 표를 읽지 않는다. 다른 인스턴스의 record 가 가리키는 파일은 들지 않는다', async () => {
  const doc = await work('plan 의 파일 없음');
  const a = (await upload(doc, 'a.png', encodePng(5, 5))).file;
  const reads = await planTableReads(async () => {
    await op(doc, [{ op: 'note.sized', input: { file: 'none' } }, { op: 'note.add', input: { text: 'file 아님' } }]);
  });
  assert.equal(reads, 0, '가리키는 파일 id 가 없으면 파일 표를 읽지 않는다');
  assert.deepEqual((await sizedNote(doc, 'none')).seen, null);
  // 파일 표에 없는 id 만 가리키면 칸이 없다
  await op(doc, [{ op: 'note.sized', input: { file: 'file-50' } }]);
  assert.deepEqual((await sizedNote(doc, 'file-50')).seen, null);
  // p1 의 record 가 a 를 가리켜도 p2 의 plan 에는 들지 않는다
  await op(doc, [{ op: 'note.add', input: { text: a.id } }]);
  const added = await engine.addInstance({ documentId: doc, participant: HUMAN_ID, tool: { name: 'host' } }, { requestId: rid(), base: await latestOf(doc), package: 'aic.fixture-files', title: '둘째' });
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal((await api(`/api/documents/${doc}/switch`, { to: 'p2', base: await latestOf(doc), requestId: rid() })).ok, true);
  await op(doc, [{ op: 'note.sized', input: { file: 'file-60' } }]);
  assert.deepEqual((await sizedNote(doc, 'file-60')).seen, null, '다른 인스턴스의 record 가 가리키는 파일은 plan 에 들지 않는다');
});

test('read_image: 코어가 SVG 출력의 파일 자리를 줄인 그림으로 채워 그린다. 그림이 아닌 파일은 빈 자리다', async () => {
  const doc = await work('그림 읽기');
  const p = (await upload(doc, 'blue.png', encodePng(2000, 2000, { color: [0, 0, 255, 255] }))).file;
  const t = (await upload(doc, 'a.txt', '글')).file;
  await op(doc, [{ op: 'note.add', input: { text: p.id } }, { op: 'note.add', input: { text: t.id } }]);
  await aiMerge(doc);
  const ai = await connect();
  const out = await callRaw(ai, 'read_image', { document: doc, size: 80 });
  const img = out.content.find((c) => c.type === 'image')!;
  const png = decodePng(Buffer.from(img.data!, 'base64'));
  assert.deepEqual([png.width, png.height], [80, 40]);
  assert.deepEqual(png.rgba(20, 20), [0, 0, 255, 255], '첫 자리는 파란 그림이다');
  assert.equal(png.alpha(60, 20), 0, '글 파일 자리는 비어 있다');
  assert.match(out.content.find((c) => c.type === 'text')!.text!, /1 work files are not pictures or have nothing to draw/);
  // PNG 저장도 같은 그림을 그린다
  const saved = await api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'png', size: 80 });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  await ai.close();
});

test('capabilities: 편집 인스턴스와 보기만 하는 인스턴스 모두 files(한도)가 있다. 없는 인스턴스에는 없다', async () => {
  const doc = await work('능력');
  const caps = await api(`/api/capabilities?document=${doc}`);
  assert.deepEqual(caps.files, { maxBytes: engine.fileLimits.maxBytes, largeBytes: LARGE });
  assert.equal((await api(`/api/capabilities?document=${doc}&instance=p99`)).files, undefined);
  // 두 번째 인스턴스를 더하고 옮기면 앞 인스턴스는 보기만 하는 화면이다. 파일은 읽을 수 있어야 한다
  const added = await engine.addInstance({ documentId: doc, participant: HUMAN_ID, tool: { name: 'host' } }, { requestId: rid(), base: await latestOf(doc), package: 'aic.fixture-files', title: '둘째' });
  assert.equal(added.ok, true, JSON.stringify(added));
  const moved = await api(`/api/documents/${doc}/switch`, { to: 'p2', base: await latestOf(doc), requestId: rid() });
  assert.equal(moved.ok, true, JSON.stringify(moved));
  const viewed = await api(`/api/capabilities?document=${doc}&instance=p1`);
  assert.equal(viewed.conceptSelection, false);
  assert.deepEqual(viewed.files, { maxBytes: engine.fileLimits.maxBytes, largeBytes: LARGE });
});

test('출력은 그 화면의 record 가 가리키는 파일만 쓴다: 가리키지 않은 파일과 다른 인스턴스의 파일을 이름으로 부르면 저장, PNG 저장, read_image 를 거절한다', async () => {
  const doc = await work('가리킨 파일만');
  const a = (await upload(doc, 'a.png', encodePng(10, 10))).file;
  const b = (await upload(doc, 'b.png', encodePng(12, 12))).file;
  await op(doc, [{ op: 'note.add', input: { text: a.id } }, { op: 'note.add', input: { text: `name:${b.id}` } }]);
  const base = await latestOf(doc);
  for (const format of ['html', 'svg', 'png']) {
    const refused = await api(`/api/documents/${doc}/outputs`, { base, format });
    assert.deepEqual([refused.ok, refused.error], [false, 'INVALID_STATE'], format);
    assert.match(refused.summary, new RegExp(`no record of this screen points to file ${b.id}`), format);
  }
  await aiMerge(doc);
  const ai = await connect();
  const read = JSON.parse((await callRaw(ai, 'read_image', { document: doc })).content[0].text!);
  assert.deepEqual([read.ok, read.error], [false, 'INVALID_STATE']);
  assert.match(read.summary, new RegExp(`points to file ${b.id}`));
  await ai.close();
  // 다른 인스턴스(p1)가 가리키는 파일도 p2 의 출력에서는 쓰지 못한다
  await op(doc, [{ op: 'note.remove', input: { note: (await notes(doc)).find((x) => x.text === `name:${b.id}`)!.id } }]);
  const added = await engine.addInstance({ documentId: doc, participant: HUMAN_ID, tool: { name: 'host' } }, { requestId: rid(), base: await latestOf(doc), package: 'aic.fixture-files', title: '둘째' });
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal((await api(`/api/documents/${doc}/switch`, { to: 'p2', base: await latestOf(doc), requestId: rid() })).ok, true);
  await op(doc, [{ op: 'note.add', input: { text: `name:${a.id}` } }]);
  const other = await api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'html' });
  assert.deepEqual([other.ok, other.error], [false, 'INVALID_STATE']);
  assert.match(other.summary, new RegExp(`no record of this screen points to file ${a.id}`));
  // p2 가 스스로 가리키면 된다
  await op(doc, [{ op: 'note.add', input: { text: a.id } }]);
  await op(doc, [{ op: 'note.remove', input: { note: (await notes(doc)).find((x) => x.text === `name:${a.id}`)!.id } }]);
  assert.equal((await api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'html' })).ok, true);
});

test('data: 주소와 내려주는 머리의 형식: 가져온 파일 줄의 media type 에 따옴표나 < 가 있으면 application/octet-stream 으로 쓰고, 셈한 길이가 맞다', async () => {
  const doc = await work('형식 거르기');
  const bytes = Buffer.from('<b>안</b>', 'utf8');
  await storage.transaction(doc, async (tx) => {
    await tx.putBlobBytes(bytes);
    await tx.insertWorkFile({
      id: 'file-90', digest: sha(bytes), mediaType: 'text/html"><script>alert(1)</script>', kind: 'text', encoding: 'utf-8', bytes: bytes.length, fileName: 'x.html',
      width: null, height: null, reducedKind: null, reduced: null, large: false, originalRemovedAt: null, keptUnusedAt: null, createdBy: HUMAN_ID, createdAt: '2026-11-25T00:00:00Z',
    });
  });
  await op(doc, [{ op: 'note.add', input: { text: 'file-90' } }]);
  const saved = await api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'html' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${saved.output}/file`, { headers: auth() });
  const html = Buffer.from(await res.arrayBuffer());
  assert.equal(Number(res.headers.get('content-length')), html.length, '미리 셈한 길이가 쓴 바이트와 같다');
  assert.ok(html.toString('utf8').includes(`src="data:application/octet-stream;base64,${bytes.toString('base64')}"`));
  assert.ok(!html.toString('utf8').includes('<script>alert'));
  assert.equal((await fileRes(doc, 'file-90')).headers.get('content-type'), 'application/octet-stream');
  // 맞는 형식은 그대로 쓴다(빈칸만 뺀다)
  const ok = (await upload(doc, 't.csv', 'a,b\n')).file;
  assert.equal((await fileRes(doc, ok.id)).headers.get('content-type'), 'text/csv;charset=utf-8');
});

/** aic 명령을 띄우고 끝나기를 기다린다. 이 프로세스의 코어가 그동안 답해야 하므로 spawnSync 를 쓰지 않는다. */
function aic(...args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const env = { ...process.env };
  delete env.AIC_URL;
  return new Promise((done) => {
    const child = spawn(process.execPath, [...layout().nodeArgs, ...args], { cwd: os.tmpdir(), env });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (s: string) => (stdout += s));
    child.stderr.setEncoding('utf8').on('data', (s: string) => (stderr += s));
    child.on('exit', (status) => done({ status, stdout, stderr }));
  });
}

test('원본 없이 옮긴 저장소: 줄은 원본이 있다고 하는데 보관소에 없는 큰 파일의 수를 작업 내보내기의 머리(x-aic-originals-missing)와 aic export 의 한 줄로 알린다', { timeout: 120_000 }, async () => {
  const doc = await work('원본이 없는 큰 파일');
  const present = encodePng(310, 210, { noise: true, level: 0 });
  assert.ok(present.length > LARGE);
  assert.equal((await upload(doc, 'p.png', present)).file.large, true);
  // 원본 없이 옮긴 저장소의 줄처럼, 원본을 지우지 않았다고 적혔지만 보관소에 원본이 없는 큰 파일 둘(같은 원본을 가리키는 줄 둘은 하나로 친다)
  const absent = Buffer.from('보관소에 없는 원본');
  const row = (id: string) => ({
    id, digest: sha(absent), mediaType: 'application/octet-stream', kind: 'other' as const, encoding: null, bytes: 20 * 1024 * 1024, fileName: `${id}.bin`,
    width: null, height: null, reducedKind: null, reduced: null, large: true, originalRemovedAt: null, keptUnusedAt: null, createdBy: HUMAN_ID, createdAt: '2026-11-25T00:00:00Z',
  });
  await storage.transaction(doc, async (tx) => {
    await tx.insertWorkFile(row('file-91'));
    await tx.insertWorkFile(row('file-92'));
  });
  assert.equal(await storage.hasLargeFile(doc, sha(absent)), false);
  const headers = async (query: string) => {
    const res = await fetch(`${server.url}/api/documents/${doc}/export${query}`, { headers: auth() });
    await res.arrayBuffer();
    assert.equal(res.status, 200);
    return ['x-aic-originals', 'x-aic-originals-left', 'x-aic-originals-missing'].map((h) => res.headers.get(h));
  };
  assert.deepEqual(await headers('?bundle=1&originals=1'), ['1', '0', '1'], '담기를 골라도 없는 원본은 담지 못한다');
  assert.deepEqual(await headers('?bundle=1'), ['0', '1', '1']);
  assert.deepEqual(await headers(''), ['0', '1', '1'], 'SQLite 파일 하나로 내보내도 싣는다');
  const plain = await work('큰 파일이 없는 작업');
  const none = await fetch(`${server.url}/api/documents/${plain}/export?bundle=1`, { headers: auth() });
  await none.arrayBuffer();
  assert.equal(none.headers.get('x-aic-originals-missing'), '0');

  // aic export 는 그 수를 한 줄로 알린다. --port 의 이 코어가 --data 의 사람 키로 답하므로 그 코어에서 받는다
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-work-files-cli-'));
  try {
    fs.writeFileSync(path.join(data, 'keys.json'), JSON.stringify({ human: humanKey, ai: aiKey }));
    const port = new URL(server.url).port;
    const line = /1 original\(s\) of large files are not in this storage and could not be included\. The receiver sees the reduced images\./;
    const withOriginals = await aic('export', doc, '--out', path.join(data, 'with.zip'), '--originals', '--data', data, '--port', port);
    assert.equal(withOriginals.status, 0, withOriginals.stderr);
    assert.match(withOriginals.stdout, /Put 1 original\(s\) of large files in originals\/\./);
    assert.match(withOriginals.stdout, line);
    const without = await aic('export', doc, '--out', path.join(data, 'without.zip'), '--data', data, '--port', port);
    assert.equal(without.status, 0, without.stderr);
    assert.match(without.stdout, line);
    const nothing = await aic('export', plain, '--out', path.join(data, 'plain.zip'), '--data', data, '--port', port);
    assert.equal(nothing.status, 0, nothing.stderr);
    assert.doesNotMatch(nothing.stdout, /큰 파일의 원본/);
  } finally {
    fs.rmSync(data, { recursive: true, force: true });
  }
});

/** 한 픽셀 폭의 검은 줄과 흰 줄이 번갈아 드는 그림. 원본 크기로 그리면 줄이 그대로 남고, 줄인 그림(1024px)을 늘려 그리면 섞여 회색이 된다. */
const stripes = (width: number, height: number) => encodePng(width, height, { color: [0, 0, 0, 255], stripes: [255, 255, 255, 255], level: 0 });
/** 저장한 PNG 의 가운데 줄에서 원본의 줄 색에 가까운(검은 열은 64 미만, 흰 열은 192 초과) 픽셀의 비율. 그리는 프로그램이 조금 부드럽게 그린다. */
function sharpRatio(png: ReturnType<typeof decodePng>): number {
  const y = Math.floor(png.height / 2);
  let same = 0;
  for (let x = 0; x < png.width; x += 1) {
    const [r] = png.rgba(x, y);
    if (x % 2 === 1 ? r > 192 : r < 64) same += 1;
  }
  return same / png.width;
}
/** 그 파일 하나를 가리키는 쪽지만 있는 화면을 가장 긴 변 1500 의 PNG 로 저장하고, 답과 저장한 PNG 를 돌려준다. */
async function savePng(doc: string, file: string) {
  for (const x of await notes(doc)) await op(doc, [{ op: 'note.remove', input: { note: x.id } }]);
  await op(doc, [{ op: 'note.add', input: { text: file } }]);
  const saved = await api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'png', size: 1500 });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${saved.output}/file`, { headers: auth() });
  return { saved, png: decodePng(Buffer.from(await res.arrayBuffer())) };
}

test('PNG 저장은 큰 원본도 가장 긴 변이 4096 이하면 원본으로 그린다. 4096 을 넘거나, 바이트 한도를 넘거나, 원본을 지웠으면 줄인 그림이고 reduced 로 알린다', { timeout: 120_000 }, async () => {
  const doc = await work('큰 원본 그리기');
  const wide = stripes(1500, 12);
  const p = (await upload(doc, 'wide.png', wide)).file;
  assert.deepEqual([p.large, p.reduced, p.width], [true, 'image', 1500], '큰 파일이고 줄인 그림(1024px)이 있다');
  // 원본으로 그렸다: 1500px 의 줄이 그대로다
  const first = await savePng(doc, p.id);
  assert.deepEqual([first.png.width, first.saved.reduced], [1500, undefined]);
  assert.ok(sharpRatio(first.png) > 0.95, `원본의 줄이 남아야 한다(${sharpRatio(first.png)})`);
  assert.doesNotMatch(first.saved.summary, /줄인 그림/);

  // 가장 긴 변이 4096 을 넘는 큰 그림은 줄인 그림이다
  const huge = (await upload(doc, 'huge.png', stripes(4100, 5))).file;
  assert.deepEqual([huge.large, huge.reduced], [true, 'image']);
  const second = await savePng(doc, huge.id);
  assert.equal(second.saved.reduced, 1);
  assert.match(second.saved.summary, /1 file was drawn with reduced pictures instead of the originals/);

  // 바이트가 줄인 그림을 만드는 원본의 한도(reduceImageMaxBytes)를 넘으면 줄인 그림이다
  const limits = { ...engine.fileLimits };
  try {
    engine.fileLimits = { ...limits, reduceImageMaxBytes: wide.length - 1 };
    const third = await savePng(doc, p.id);
    assert.equal(third.saved.reduced, 1);
    assert.ok(sharpRatio(third.png) < 0.5, '바이트 한도를 넘으면 줄인 그림이다');
  } finally {
    engine.fileLimits = limits;
  }

  // 줄에 가로와 세로를 작게 거짓으로 적어도 바이트에서 다시 읽어 줄인 그림을 쓴다. 적힌 바이트 수보다 긴 원본도 줄인 그림이다
  const real = await storage.transaction(doc, (tx) => tx.workFile(huge.id));
  const realWide = await storage.transaction(doc, (tx) => tx.workFile(p.id));
  await storage.transaction(doc, async (tx) => {
    await tx.insertWorkFile({ ...real!, id: 'file-95', width: 100, height: 5 });
    await tx.insertWorkFile({ ...realWide!, id: 'file-96', bytes: 1000 });
  });
  const lied = await savePng(doc, 'file-95');
  assert.equal(lied.saved.reduced, 1, '바이트에서 다시 읽은 크기가 4096 을 넘는다');
  const short = await savePng(doc, 'file-96');
  assert.equal(short.saved.reduced, 1, '적힌 바이트 수를 넘게 읽으면 멈추고 줄인 그림을 쓴다');
  assert.ok(sharpRatio(short.png) < 0.5);
});

test('PNG 저장: 원본을 지운 큰 파일은 같은 원본이 다른 작업 때문에 보관소에 남아 있어도 줄인 그림이다', { timeout: 120_000 }, async () => {
  const keep = await work('원본을 쓰는 다른 작업');
  const doc = await work('원본을 지운 작업');
  const wide = stripes(1500, 12);
  await upload(keep, 'wide.png', wide);
  const p = (await upload(doc, 'wide.png', wide)).file;
  await op(doc, [{ op: 'note.add', input: { text: p.id } }]);
  await op(doc, [{ op: 'note.remove', input: { note: (await notes(doc)).find((x) => x.text === p.id)!.id } }]);
  const removed = await api(`/api/documents/${doc}/files/${p.id}/remove`, {});
  assert.equal(removed.removed, true, JSON.stringify(removed));
  assert.match(removed.summary, /Another work in the same storage uses the same original/);
  assert.equal(await storage.hasLargeFile(keep, sha(wide)), true);
  const out = await savePng(doc, p.id);
  assert.equal(out.saved.reduced, 1);
  assert.ok(sharpRatio(out.png) < 0.5, `원본을 지웠으면 줄인 그림이다(${sharpRatio(out.png)})`);
});

/**
 * 코어가 그림을 그리려고 만든 임시 폴더(aic-draw-)를 모은다. 코어는 fs.promises.mkdtemp 로 만들므로 그것을 감싸 이름을 적는다. stop 은 감싼
 * 것을 되돌린다.
 */
function drawFolders() {
  const made: string[] = [];
  const real = fs.promises.mkdtemp;
  fs.promises.mkdtemp = (async (prefix: string, options?: unknown) => {
    const dir = await (real as (p: string, o?: unknown) => Promise<string>).call(fs.promises, prefix, options);
    if (path.basename(String(prefix)).startsWith('aic-draw-')) made.push(dir);
    return dir;
  }) as typeof fs.promises.mkdtemp;
  return { made, stop: () => (fs.promises.mkdtemp = real) };
}

test('PNG 저장은 8MB 를 넘는 PNG 도 저장한다(무작위 픽셀의 큰 원본을 2048 로). 한도는 저장하는 PNG 의 것(MAX_SAVED_PNG_BYTES)이다', { timeout: 120_000 }, async () => {
  const doc = await work('큰 PNG 저장');
  const noise = encodePng(2048, 2048, { random: true, level: 1 });
  const p = (await upload(doc, 'noise.png', noise)).file;
  assert.equal(p.large, true);
  await op(doc, [{ op: 'note.add', input: { text: p.id } }]);
  const saved = await api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'png', size: 2048 });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.ok(saved.bytes > 8 * 1024 * 1024, `8MB 를 넘는 PNG 다(${saved.bytes} 바이트)`);
  assert.deepEqual([saved.width, saved.height, saved.reduced], [2048, 2048, undefined]);
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${saved.output}/file`, { headers: auth() });
  const body = Buffer.from(await res.arrayBuffer());
  assert.equal(body.length, saved.bytes);
  assert.deepEqual([decodePng(body).width, decodePng(body).height], [2048, 2048]);
});

test('그리는 임시 폴더는 PNG 저장과 read_image 가 성공해도, 그리는 프로세스가 멈춰도, 크기 한도를 넘어도, 원본을 읽다 실패해도 지운다', { timeout: 120_000 }, async () => {
  const doc = await work('임시 폴더 지우기');
  const p = (await upload(doc, 'wide.png', stripes(1500, 12))).file;
  assert.equal(p.large, true);
  await op(doc, [{ op: 'note.add', input: { text: p.id } }]);
  await aiMerge(doc);
  const folders = drawFolders();
  const gone = (what: string, count: number) => {
    assert.equal(folders.made.length, count, `${what}: 임시 폴더를 만들었다`);
    for (const d of folders.made) assert.equal(fs.existsSync(d), false, `${what}: ${d} 가 남았다`);
  };
  const save = async (body: Record<string, unknown>) => api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'png', ...body });
  const ai = await connect();
  try {
    // 성공
    assert.equal((await save({ size: 1500 })).ok, true);
    gone('PNG 저장', 1);
    const read = await callRaw(ai, 'read_image', { document: doc, size: 80 });
    assert.ok(read.content.some((c) => c.type === 'image'));
    gone('read_image', 2);
    // 그리는 프로세스가 멈춘다(resvg 가 멈추는 묶음)
    await op(doc, [{ op: 'note.add', input: { text: 'crash' } }]);
    const crashed = await save({ size: 100 });
    assert.equal(crashed.ok, false);
    assert.equal(crashed.reason, 'renderer_crashed', JSON.stringify(crashed));
    gone('그리는 프로세스가 멈춤', 3);
    await op(doc, [{ op: 'note.remove', input: { note: (await notes(doc)).find((x) => x.text === 'crash')!.id } }]);
    // 가장 긴 변의 한도를 넘는다: 같은 파일을 가리키는 쪽지 13개(SVG 가로 520)를 8배로 그리면 4160px 이다
    await op(doc, Array.from({ length: 12 }, () => ({ op: 'note.add', input: { text: p.id } })));
    const big = await save({ scale: 8 });
    assert.equal(big.ok, false);
    assert.equal(big.error, 'RESOURCE_LIMIT', JSON.stringify(big));
    gone('크기 한도를 넘음', 4);
    // 큰 원본을 임시 파일로 흘려 쓰다가 보관소의 흐름이 실패한다
    const realRead = engine.storage.readLargeFile.bind(engine.storage);
    engine.storage.readLargeFile = async (work: string, digest: string) => {
      const opened = await realRead(work, digest);
      if (!opened) return opened;
      const { Readable } = await import('node:stream');
      async function* broken() {
        let sent = 0;
        for await (const c of opened!.stream) {
          sent += 1;
          if (sent > 1) throw new Error('읽다 끊김');
          yield c as Buffer;
        }
        throw new Error('읽다 끊김');
      }
      return { bytes: opened.bytes, stream: Readable.from(broken()) };
    };
    try {
      const failed = await save({ size: 100 });
      // 보관소의 오류는 AicError 가 아니라 요청 전체의 오류(500)다. 저장하지 않았으면 된다
      assert.notEqual(failed.ok, true, JSON.stringify(failed));
    } finally {
      engine.storage.readLargeFile = realRead;
    }
    gone('원본을 읽다 실패', 5);
  } finally {
    folders.stop();
    await ai.close();
  }
});
