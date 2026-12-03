// MCP add_file(rawdev 2026-11-29, aic.png 가 그림을 base64 record 대신 작업의 파일로 받기로 함). 이 컴퓨터의 AI 가 그림 파일의 경로를 주면
// 코어가 작업의 파일로 받는다. AI 참여자만 쓰고, 그림(PNG, JPEG, GIF, WebP)만 받으며, UNC 와 장치 경로를 거절하고, 답에 바이트를 넣지 않는다.
// 경로의 글 검사는 OS 와 상관없이 같으므로 UNC 와 장치 경로 시험은 어느 OS 에서든 돈다. 큰 파일의 기준은 낮춰(64KB) 본다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { localPathProblem } from '../../packages/core/src/files/local.ts';
import { stopPngRenderer } from '../../packages/core/src/render/png.ts';
import { runner } from '../conformance/helpers.ts';
import { fileFixture } from '../fixtures/file-fixture.ts';
import { encodeGif, encodeJpeg, encodePng, WEBP_1X1 } from '../fixtures/image-encode.ts';

const LARGE = 64 * 1024;
let storage: Storage;
let server: CoreServer;
let engine: Engine;
let aiKey: string;
let humanKey: string;
let dataDir: string;
let src: string;
let ai: Client;
let n = 0;
const rid = () => `af-${(n += 1)}`;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-add-file-test-'));
  src = path.join(dataDir, '그림 폴더');
  fs.mkdirSync(src);
  storage = await openStorage(`sqlite:${path.join(dataDir, 'aic.sqlite')}`);
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([fileFixture].map((p) => [p.manifest.id, p]));
  engine = new Engine(storage, runner, plugins);
  engine.fileLimits = { ...engine.fileLimits, largeBytes: LARGE };
  server = await startCoreServer({ engine, auth, plugins, port: 0 });
  ai = await connect(aiKey);
});

after(async () => {
  await ai.close();
  await server.close();
  await storage.close();
  stopPngRenderer();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function connect(key: string) {
  const client = new Client({ name: 'add-file-ai', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return client;
}
const api = async (p: string, body?: unknown) =>
  (await fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })).json();
const list = async (doc: string) => (await api(`/api/documents/${doc}/files`)).files as Array<Record<string, unknown>>;
const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;
async function work(title: string): Promise<string> {
  const made = await api('/api/documents', { title, plugin: 'aic.fixture-files' });
  assert.ok(made.documentId, JSON.stringify(made));
  return made.documentId as string;
}
/** src 폴더에 파일을 쓰고 절대 경로를 돌려준다. */
const put = (name: string, bytes: Buffer | string) => {
  const file = path.join(src, name);
  fs.writeFileSync(file, bytes);
  return file;
};
/** add_file 을 부르고 답의 글과 풀어 낸 JSON 을 돌려준다. */
async function addFile(args: Record<string, unknown>, client = ai): Promise<{ text: string; out: Record<string, unknown> }> {
  const r = (await client.callTool({ name: 'add_file', arguments: args })) as { content: Array<{ text?: string }> };
  const text = r.content[0].text!;
  return { text, out: JSON.parse(text) as Record<string, unknown> };
}
const refused = (out: Record<string, unknown>) => [out.ok, out.error, out.reason];

/** 그 작업의 알림 연결에서 file 알림을 모은다. */
function fileEvents(doc: string) {
  const ctl = new AbortController();
  const seen: string[] = [];
  const done = (async () => {
    const res = await fetch(`${server.url}/api/documents/${doc}/events`, { headers: { authorization: `Bearer ${humanKey}` }, signal: ctl.signal });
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
const until = async (fn: () => boolean, what: string) => {
  for (let i = 0; i < 100; i += 1) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`기다리다 끝남: ${what}`);
};
/** os.tmpdir() 에 남은 add_file 의 임시 폴더. */
const leftovers = () => fs.readdirSync(os.tmpdir()).filter((x) => x.startsWith('aic-add-file-') && !x.startsWith('aic-add-file-test-'));

test('PNG, JPEG, GIF, WebP 를 받는다. 답에는 id 와 사실만 있고 바이트, data: 주소, 원래 경로가 없다. 사람 화면에 file 알림이 간다', async () => {
  const doc = await work('그림 받기');
  const events = fileEvents(doc);
  const before = leftovers().length;
  try {
    const png = encodePng(2000, 1000, { color: [0, 0, 255, 255] });
    const cases: Array<[string, Buffer, string, number, number]> = [
      ['사진.png', png, 'image/png', 2000, 1000],
      ['b.jpg', encodeJpeg(800, 600), 'image/jpeg', 800, 600],
      ['c.gif', encodeGif(40, 30), 'image/gif', 40, 30],
      ['d.webp', WEBP_1X1, 'image/webp', 1, 1],
    ];
    const ids: string[] = [];
    for (const [name, bytes, mediaType, width, height] of cases) {
      const file = put(name, bytes);
      const { text, out } = await addFile({ document: doc, path: file });
      assert.equal(out.ok, true, text);
      assert.equal(out.existed, false);
      const f = out.file as Record<string, unknown>;
      // location 은 원본이 있는 곳이다(work-folder.md 4절 2번). 이 시험의 엔진은 작업 폴더를 쓰지 않으므로 db 이고 path 가 없다
      assert.deepEqual(Object.keys(f).sort(), ['bytes', 'fileName', 'height', 'id', 'kind', 'large', 'location', 'mediaType', 'reduced', 'width'], '답의 file 은 정한 칸만 있다');
      assert.equal(f.location, 'db');
      assert.deepEqual([f.kind, f.mediaType, f.bytes, f.fileName, f.width, f.height, f.large], ['image', mediaType, bytes.length, name, width, height, false], name);
      assert.equal(f.reduced, name === '사진.png' ? 'image' : null);
      assert.ok(!text.includes(bytes.toString('base64').slice(0, 24)), '바이트(base64)가 없다');
      assert.ok(!text.includes('data:'), 'data: 주소가 없다');
      assert.ok(!text.includes(src) && !text.includes(JSON.stringify(src).slice(1, -1)) && !text.includes('그림 폴더'), '원래 경로가 없다');
      ids.push(f.id as string);
    }
    assert.deepEqual(ids, ['file-1', 'file-2', 'file-3', 'file-4']);
    // 사람의 목록에 들어 있고, 원본이 코어에 있다
    const listed = await list(doc);
    assert.deepEqual(listed.map((f) => [f.id, f.kind, f.inUse]), ids.map((id) => [id, 'image', false]));
    const orig = await fetch(`${server.url}/api/documents/${doc}/files/file-1`, { headers: { authorization: `Bearer ${humanKey}` } });
    assert.ok(Buffer.from(await orig.arrayBuffer()).equals(png), '받은 원본이 그 파일의 바이트와 같다');
    // 사람의 화면에 file 알림이 간다
    await until(() => ids.every((id) => events.seen.includes(id)), 'file 알림');
    // name 을 주면 그 이름을 보인다
    const named = await addFile({ document: doc, path: put('x.png', encodePng(3, 3)), name: 'C:\\다른\\보일 이름.PNG' });
    assert.equal((named.out.file as { fileName: string }).fileName, '보일 이름.png', '이름은 보이기만 하고 경로 부분은 뗀다');
    assert.deepEqual(leftovers().length, before, '임시 폴더를 남기지 않는다');
  } finally {
    events.stop();
    await events.done;
  }
});

test('같은 파일을 다시 넣으면 있던 파일이다(existed). 다른 경로의 같은 바이트도 같다', async () => {
  const doc = await work('다시 넣기');
  const bytes = encodePng(12, 12, { color: [10, 200, 10, 255] });
  const first = await addFile({ document: doc, path: put('same.png', bytes) });
  assert.equal(first.out.ok, true, first.text);
  const again = await addFile({ document: doc, path: path.join(src, 'same.png') });
  assert.deepEqual([again.out.ok, again.out.existed, (again.out.file as { id: string }).id], [true, true, (first.out.file as { id: string }).id]);
  const copy = await addFile({ document: doc, path: put('copy.png', bytes) });
  assert.deepEqual([copy.out.existed, (copy.out.file as { id: string }).id], [true, (first.out.file as { id: string }).id]);
  assert.equal((await list(doc)).length, 1);
});

test('그림이 아니면 받지 않고 줄도 생기지 않는다: 키가 든 JSON(이름이 .png 여도), SVG, 크기를 읽지 못하는 PNG. 거절 글에 파일 내용이 없다', async () => {
  const doc = await work('그림만');
  const secret = '{"apiKey":"sk-test-aic-add-file-secret-0123456789","dsn":"postgres://user:pw@host/db"}';
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>';
  const broken = encodePng(10, 10);
  broken.write('XXXX', 12, 'latin1');
  for (const [name, bytes] of [['keys.json', secret], ['keys.png', secret], ['pic.svg', svg], ['broken.png', broken]] as const) {
    const { text, out } = await addFile({ document: doc, path: put(name, bytes) });
    // keys.json 은 비밀 파일의 이름이라 그림인지 보기 전에 거절한다(work-folder.md 7절)
    assert.deepEqual(refused(out), name === 'keys.json' ? [false, 'PERMISSION_DENIED', 'secret_file'] : [false, 'INVALID_INPUT', 'not_an_image'], `${name}: ${text}`);
    assert.ok(!text.includes('sk-test') && !text.includes('postgres://') && !text.includes('<rect'), `${name}: 거절 글에 내용이 없다`);
  }
  assert.deepEqual(await list(doc), [], '그림이 아니면 파일 줄이 생기지 않는다');
});

test('경로: 상대 경로, 디렉터리, 없는 파일, UNC 와 장치 경로를 거절한다. UNC 와 장치 경로는 글 검사라 어느 OS 에서든 같다', async () => {
  const doc = await work('경로');
  const real = put('real.png', encodePng(4, 4));
  // 상대 경로와 드라이브가 없는 경로
  for (const p of ['real.png', `.${path.sep}real.png`, '\\Users\\a.png', 'C:a.png']) {
    assert.deepEqual(refused((await addFile({ document: doc, path: p })).out), [false, 'INVALID_INPUT', 'path_not_absolute'], p);
  }
  // UNC 와 장치 경로. 앞의 둘은 있는 파일을 장치 경로로 가리킨다(있는 파일이어도 글로 거절한다)
  const unc = ['\\\\?\\' + real, '\\\\.\\' + real, '\\\\aic-test.invalid\\share\\a.png', '//aic-test.invalid/share/a.png', '\\/aic-test.invalid/share/a.png', '\\\\?\\UNC\\aic-test.invalid\\share\\a.png'];
  for (const p of unc) assert.deepEqual(refused((await addFile({ document: doc, path: p })).out), [false, 'INVALID_INPUT', 'path_remote'], p);
  // 디렉터리와 없는 파일
  assert.deepEqual(refused((await addFile({ document: doc, path: src })).out), [false, 'INVALID_INPUT', 'not_a_file']);
  const missing = await addFile({ document: doc, path: path.join(src, '없는 그림.png') });
  assert.deepEqual(refused(missing.out), [false, 'TARGET_NOT_FOUND', 'path_not_found']);
  // realpath 한 결과도 같은 검사를 지나야 한다(링크 검사를 지난 뒤 realpath 가 UNC 를 돌려주는 경우를 흉내 낸다)
  const realpath = fs.promises.realpath;
  try {
    fs.promises.realpath = (async () => '\\\\aic-test.invalid\\share\\real.png') as unknown as typeof fs.promises.realpath;
    assert.deepEqual(refused((await addFile({ document: doc, path: real })).out), [false, 'INVALID_INPUT', 'path_remote']);
  } finally {
    fs.promises.realpath = realpath;
  }
  assert.deepEqual(await list(doc), []);
});

test('경로의 글 검사(localPathProblem): Windows 는 드라이브 글자의 경로만, 그 밖은 / 로 시작하는 경로만 받고 UNC 와 장치 경로는 어디서든 거절한다', () => {
  const reason = (p: unknown, platform: NodeJS.Platform) => localPathProblem(p, platform)?.reason ?? null;
  for (const p of ['C:\\a\\b.png', 'c:/a/b.png', 'Z:\\그림.png']) assert.equal(reason(p, 'win32'), null, p);
  for (const p of ['/home/me/a.png', '/a\\b.png']) assert.equal(reason(p, 'linux'), null, p);
  for (const platform of ['win32', 'linux', 'darwin'] as const) {
    for (const p of ['\\\\server\\share\\a.png', '//server/share/a.png', '\\\\?\\C:\\a.png', '\\\\.\\C:\\a.png', '\\\\?\\UNC\\server\\share', '/\\server\\a.png']) assert.equal(reason(p, platform), 'path_remote', `${platform} ${p}`);
    for (const p of ['a.png', './a.png', 'C:a.png']) assert.equal(reason(p, platform), 'path_not_absolute', `${platform} ${p}`);
    assert.equal(reason('', platform), 'path_not_string');
    assert.equal(reason(3, platform), 'path_not_string');
    assert.equal(reason('/a\u0000.png', platform), 'path_invalid');
  }
  // Windows 의 드라이브가 없는 경로와 NT 경로(\??\), POSIX 의 Windows 경로
  for (const p of ['/a/b.png', '\\a\\b.png', '\\??\\C:\\a.png', '\\??\\UNC\\server\\share']) assert.equal(reason(p, 'win32'), 'path_not_absolute', p);
  assert.equal(reason('C:\\a\\b.png', 'linux'), 'path_not_absolute');
});

test('링크: 이 컴퓨터의 그림을 가리키는 링크는 따라가 받고, UNC 를 가리키는 링크는 따라가기 전에 거절한다', async (t) => {
  const doc = await work('링크');
  const target = put('target.png', encodePng(6, 5));
  const local = path.join(src, 'local-link.png');
  const remote = path.join(src, 'remote-link.png');
  try {
    fs.symlinkSync(target, local, 'file');
    fs.symlinkSync('\\\\aic-test.invalid\\share\\a.png', remote, 'file');
  } catch (e) {
    // Windows 는 개발자 모드나 관리자 권한이 없으면 링크를 만들지 못한다
    t.skip(`링크를 만들지 못했다(${(e as NodeJS.ErrnoException).code})`);
    return;
  }
  const followed = await addFile({ document: doc, path: local });
  assert.equal(followed.out.ok, true, followed.text);
  assert.deepEqual([(followed.out.file as { width: number }).width, (followed.out.file as { fileName: string }).fileName], [6, 'local-link.png'], '이름은 준 경로의 마지막 이름이다');
  const started = Date.now();
  const r = await addFile({ document: doc, path: remote });
  assert.deepEqual(refused(r.out), [false, 'INVALID_INPUT', 'path_remote'], r.text);
  assert.ok(Date.now() - started < 3000, '바깥 서버에 닿으려 하지 않는다');
  assert.equal((await list(doc)).length, 1);
});

test('한도: 한 파일의 한도를 넘는 그림은 받지 않는다. 검사한 뒤 파일이 커져도 복사하다 멈춘다. 검사한 뒤 바뀐 파일은 받지 않는다', async () => {
  const doc = await work('한도');
  const big = put('big.png', encodePng(64, 64, { noise: true, level: 0 }));
  const saved = { ...engine.fileLimits };
  const lstat = fs.promises.lstat;
  try {
    engine.fileLimits = { ...saved, maxBytes: 5000 };
    assert.ok(fs.statSync(big).size > 5000);
    assert.deepEqual(refused((await addFile({ document: doc, path: big })).out), [false, 'RESOURCE_LIMIT', 'file_too_large']);
    // 검사(lstat)에는 작게 보였는데 복사하는 동안 한도를 넘는 경우: 복사하다 멈춘다
    const real = fs.realpathSync(big);
    const fake = (change: (st: fs.Stats) => void) => {
      fs.promises.lstat = (async (p: fs.PathLike, o?: unknown) => {
        const st = await lstat(p, o as never);
        if (String(p) === real) change(st as fs.Stats);
        return st;
      }) as typeof fs.promises.lstat;
    };
    fake((st) => (st.size = 10));
    const grown = (await addFile({ document: doc, path: big })).out;
    assert.deepEqual(refused(grown), [false, 'RESOURCE_LIMIT', 'file_too_large']);
    // 복사하다 멈춘 것이다(다 복사한 뒤 받는 쪽의 크기 검사가 거절하면 글이 "파일이 N 로 한도(...)를 넘는다" 다)
    assert.match(String(grown.summary), /^The file is over the limit for one file \(/);
    // 검사한 파일과 연 파일이 다르면(바꿔치기) 받지 않는다
    engine.fileLimits = saved;
    fake((st) => (st.ino = st.ino ? 0 : 1));
    assert.deepEqual(refused((await addFile({ document: doc, path: big })).out), [false, 'INVALID_INPUT', 'path_changed']);
  } finally {
    fs.promises.lstat = lstat;
    engine.fileLimits = saved;
  }
  assert.deepEqual(await list(doc), []);
  // 큰 파일(largeBytes 초과)도 그림이면 받는다. 원본은 변경 기록 밖에 둔다
  const ok = await addFile({ document: doc, path: put('large.png', encodePng(300, 200, { noise: true, level: 0 })) });
  assert.deepEqual([ok.out.ok, (ok.out.file as { large: boolean }).large, (ok.out.file as { reduced: string }).reduced], [true, true, 'image'], ok.text);
});

test('사람 키의 MCP 연결은 add_file 을 거절하고 줄이 생기지 않는다', async () => {
  const doc = await work('사람 키');
  const human = await connect(humanKey);
  try {
    const { out } = await addFile({ document: doc, path: put('h.png', encodePng(4, 4)) }, human);
    assert.deepEqual(refused(out), [false, 'PERMISSION_DENIED', 'not_ai']);
  } finally {
    await human.close();
  }
  assert.deepEqual(await list(doc), []);
});

test('add_file 은 record 를 바꾸지 않는다. 받은 id 를 AI 가 조작에 넣으면 plan 이 그림의 크기를 받고, 그 조작은 되돌리기로 빠지며 파일은 남는다', async () => {
  const doc = await work('그 뒤의 조작');
  const start = await latestOf(doc);
  const added = await addFile({ document: doc, path: put('piece.png', encodePng(48, 32)) });
  const id = (added.out.file as { id: string }).id;
  // add_file 은 record 를 바꾸지 않는다(revision 이 그대로다)
  assert.equal(await latestOf(doc), start);
  const aiCtx = { documentId: doc, participant: AI_ID, tool: { name: 'test' } };
  const applied = await engine.apply(aiCtx, { requestId: rid(), base: start, steps: [{ op: 'note.sized', input: { file: id } }] });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  const concept = async () => ((await ai.callTool({ name: 'read_concept', arguments: { document: doc } })).content as Array<{ text: string }>)[0].text;
  assert.match(await concept(), new RegExp(`sized ${id} \\{[^}]*"width":48,"height":32\\} seen=${id}`));
  // 그 조작은 되돌리기로 뺄 수 있고, 파일은 작업에 남는다
  const restored = await engine.restore(aiCtx, { requestId: rid(), base: (applied as { revision: string }).revision, to: start });
  assert.equal(restored.ok, true, JSON.stringify(restored));
  assert.doesNotMatch(await concept(), /sized /);
  assert.equal((await list(doc)).length, 1);
});
