// 화면이 작업의 파일을 사람에게 내려받게 하기(호스트의 downloadFile, rawdev 2026-12-01 "모든 파일에 대해")의 끝에서 끝까지. 코어 API
// (GET .../files/<file>/download)는 실제 서버로, 호스트의 부름은 host.js 의 조각을 vm 으로 돌려 같은 서버에 붙여 본다. 파일을 쓰는 플러그인은
// 시험용 패키지(tests/fixtures/file-fixture.ts)이고 글이 파일 id 와 똑같은 쪽지가 그 파일을 가리킨다. 큰 파일의 기준은 낮춰(64KB) 본다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import vm from 'node:vm';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, Reads, type Storage } from '../../packages/core/src/index.ts';
import { WorkFiles } from '../../packages/core/src/files/files.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { runner } from '../conformance/helpers.ts';
import { fileFixture } from '../fixtures/file-fixture.ts';
import { encodePng } from '../fixtures/image-encode.ts';
import { koreanHost } from './host-lang.ts';

const LARGE = 64 * 1024;
let storage: Storage;
let server: CoreServer;
let engine: Engine;
let aiKey: string;
let humanKey: string;
let dataDir: string;
let n = 0;
const rid = () => `dl-${(n += 1)}`;

before(async () => {
  // 큰 원본이 SQLite 파일 옆의 large-files 폴더에 들도록 파일 저장소를 쓴다
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-file-download-'));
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
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const auth = (key = humanKey) => ({ authorization: `Bearer ${key}` });
const api = async (p: string, body?: unknown, key = humanKey) =>
  (await fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...auth(key), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })).json();
const upload = async (doc: string, name: string, bytes: Buffer | string) => {
  const res = await fetch(`${server.url}/api/documents/${doc}/files?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { ...auth(), 'content-type': 'application/octet-stream' }, body: typeof bytes === 'string' ? bytes : new Uint8Array(bytes) });
  const out = await res.json();
  assert.equal(out.ok, true, JSON.stringify(out));
  return out.file as { id: string; large: boolean; mediaType: string; fileName: string };
};
/** 내려받기. q 는 instance 와 name 이다. */
const download = (doc: string, id: string, q: Record<string, string> = {}, key = humanKey) => {
  const query = String(new URLSearchParams(q));
  return fetch(`${server.url}/api/documents/${doc}/files/${id}/download${query ? `?${query}` : ''}`, { headers: auth(key) });
};
/** 거절은 200 의 JSON(ok: false)이다. 내려받기의 응답이 아님을 함께 본다. */
const refused = async (res: Response) => {
  assert.match(res.headers.get('content-type') ?? '', /json/);
  assert.equal(res.headers.get('content-disposition'), null);
  return res.json() as Promise<{ ok: boolean; error: string; reason?: string; summary: string; details?: Record<string, unknown> }>;
};
const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;
const notes = async (doc: string) => ((await api(`/api/documents/${doc}/concept`)).body as { notes: Array<{ id: string; text: string }> }).notes;
async function op(doc: string, steps: unknown[]) {
  const out = await api(`/api/documents/${doc}/operations`, { requestId: rid(), base: await latestOf(doc), steps });
  assert.equal(out.ok, true, JSON.stringify(out));
  return out;
}
async function work(title: string): Promise<string> {
  const made = await api('/api/documents', { title, plugin: 'aic.fixture-files' });
  assert.ok(made.documentId, JSON.stringify(made));
  return made.documentId as string;
}
/** 두 번째 인스턴스(p2)를 더하고 그리로 옮긴다. p1 은 보기만 하는 화면이 된다. */
async function secondScreen(doc: string) {
  const added = await engine.addInstance({ documentId: doc, participant: HUMAN_ID, tool: { name: 'host' } }, { requestId: rid(), base: await latestOf(doc), package: 'aic.fixture-files', title: '둘째' });
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal((await api(`/api/documents/${doc}/switch`, { to: 'p2', base: await latestOf(doc), requestId: rid() })).ok, true);
}
/** WAV 처럼 보이는 작은 바이너리(NUL 이 있어 글이 아니다). 이름이 .wav 라 형식은 audio/wav 다. */
const wavBytes = (fill: number) => Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt '), Buffer.alloc(300, fill)]);
/** 큰 파일(64KB 를 넘는다). 처음이 0 이라 글이 아니다. */
const bigBytes = (seed: number) => {
  const b = Buffer.alloc(LARGE + 5000);
  for (let i = 0; i < b.length; i += 1) b[i] = (i * 131 + seed) % 256;
  b[0] = 0;
  return b;
};

test('내려받기: 그 화면의 record 가 가리키는 파일의 원본을 그대로 주고, 머리는 내려받기만 하게 한다. 출력 기록에는 남지 않는다', async () => {
  const doc = await work('내려받기');
  const wav = wavBytes(3);
  const a = await upload(doc, 'Jump.wav', wav);
  assert.equal(a.mediaType, 'audio/wav');
  await op(doc, [{ op: 'note.add', input: { text: a.id } }]);
  const res = await download(doc, a.id);
  assert.equal(res.status, 200);
  assert.deepEqual(
    ['content-type', 'content-length', 'content-disposition', 'x-content-type-options', 'cache-control', 'content-security-policy', 'x-aic-file-name', 'x-aic-media-type'].map((h) => res.headers.get(h)),
    ['application/octet-stream', String(wav.length), `attachment; filename="Jump.wav"; filename*=UTF-8''Jump.wav`, 'nosniff', 'no-store', "default-src 'none'; sandbox", 'Jump.wav', 'audio/wav'],
  );
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(wav), '원본의 바이트 그대로다');
  // 내려받기는 출력이 아니다
  assert.deepEqual((await api(`/api/documents/${doc}/outputs`)).outputs, []);
  // GET 만 받는다
  assert.equal((await fetch(`${server.url}/api/documents/${doc}/files/${a.id}/download`, { method: 'POST', headers: auth() })).status, 405);
});

test('내려받기의 이름: 준 이름에서 경로, 제어 글자, 따옴표, 줄바꿈, 방향 바꾸는 글자를 지우고, 머리의 두 칸은 그 이름을 안전하게 적는다', async () => {
  const doc = await work('내려받기 이름');
  const a = await upload(doc, 'Jump.wav', wavBytes(4));
  await op(doc, [{ op: 'note.add', input: { text: a.id } }]);
  const named = async (name: string) => {
    const res = await download(doc, a.id, { name });
    assert.equal(res.status, 200);
    await res.arrayBuffer();
    return { disposition: res.headers.get('content-disposition')!, fileName: decodeURIComponent(res.headers.get('x-aic-file-name')!) };
  };
  // 경로 부분은 떼고, 따옴표와 콜론과 오른쪽에서 왼쪽으로 쓰는 글자(U+202E)는 _ 로 바꾼다. 확장자는 작은 글자로 쓴다
  const evil = await named('..\\..\\x"y:z‮gpj.WAV');
  assert.equal(evil.fileName, 'x_y_z_gpj.wav');
  assert.equal(evil.disposition, `attachment; filename="x_y_z_gpj.wav"; filename*=UTF-8''x_y_z_gpj.wav`);
  // 줄바꿈이 든 이름은 머리를 나누지 못하게 통째로 file 이 된다(올릴 때의 이름 정리와 같다)
  const header = await named('a.wav"\r\nSet-Cookie: x=1\r\n\r\n<b>');
  assert.deepEqual([header.fileName, header.disposition], ['file', `attachment; filename="file"; filename*=UTF-8''file`]);
  assert.equal((await named('../../etc/passwd')).fileName, 'passwd');
  // 윈도가 막는 이름(con)은 앞에 _ 를 붙인다
  assert.equal((await named('con.wav')).fileName, '_con.wav');
  // 따옴표(') 와 괄호는 filename* 칸에서 % 로 적는다(RFC 5987). filename 칸은 따옴표 안이라 그대로다
  assert.equal((await named("it's (1).wav")).disposition, `attachment; filename="it's (1).wav"; filename*=UTF-8''it%27s%20%281%29.wav`);
  // ASCII 밖의 글자는 filename 칸에서 _ 이고 filename* 칸에 UTF-8 로 있다
  const korean = await named('점프 소리.wav');
  assert.equal(korean.fileName, '점프 소리.wav');
  assert.equal(korean.disposition, `attachment; filename="__ __.wav"; filename*=UTF-8''${encodeURIComponent('점프 소리.wav')}`);
  // 빈 이름과 공백만 있는 이름은 파일의 이름이다
  assert.equal((await named('   ')).fileName, 'Jump.wav');
  // 가져온 작업의 줄은 무엇이든 적을 수 있다. 줄의 이름과 형식도 정리하고, HTML 이라도 내려받기만 한다
  const html = Buffer.from('<script>alert(1)</script>', 'utf8');
  await storage.transaction(doc, async (tx) => {
    await tx.putBlobBytes(html);
    await tx.insertWorkFile({
      id: 'file-90', digest: createHash('sha256').update(html).digest('hex'), mediaType: 'text/html"><script>', kind: 'text', encoding: 'utf-8', bytes: html.length,
      fileName: 'a"b\r\nc/../d.html', width: null, height: null, reducedKind: null, reduced: null, large: false, originalRemovedAt: null, keptUnusedAt: null, createdBy: HUMAN_ID, createdAt: '2026-12-01T00:00:00Z',
    });
  });
  await op(doc, [{ op: 'note.add', input: { text: 'file-90' } }]);
  const res = await download(doc, 'file-90');
  assert.deepEqual(
    ['content-type', 'x-aic-media-type', 'content-disposition', 'content-security-policy'].map((h) => res.headers.get(h)),
    ['application/octet-stream', 'application/octet-stream', `attachment; filename="d.html"; filename*=UTF-8''d.html`, "default-src 'none'; sandbox"],
  );
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(html));
});

test('내려받기의 권한: 가리키지 않는 파일, 다른 인스턴스의 파일, 없는 파일, 파일 id 가 아닌 것, 없는 인스턴스는 거절하고 AI 키는 403 이다', async () => {
  const doc = await work('내려받기 권한');
  const a = await upload(doc, 'a.wav', wavBytes(5));
  const b = await upload(doc, 'b.png', encodePng(6, 6));
  await op(doc, [{ op: 'note.add', input: { text: a.id } }, { op: 'note.add', input: { text: 'file-99' } }, { op: 'note.add', input: { text: `name:${b.id}` } }]);
  // 아무 record 도 가리키지 않는 파일(쪽지 글이 "name:file-2" 처럼 더 긴 글이면 가리키지 않는다)
  const notUsed = await refused(await download(doc, b.id));
  assert.deepEqual([notUsed.ok, notUsed.error, notUsed.reason, notUsed.details], [false, 'PERMISSION_DENIED', 'file_not_used', { file: b.id }]);
  assert.match(notUsed.summary, new RegExp(`No record of screen p1 points to ${b.id}`));
  // 가리키지만 작업에 없는 파일, 파일 id 가 아닌 것, 없는 인스턴스
  assert.deepEqual((({ ok, error }) => [ok, error])(await refused(await download(doc, 'file-99'))), [false, 'TARGET_NOT_FOUND']);
  assert.deepEqual((({ ok, error }) => [ok, error])(await refused(await download(doc, 'abc'))), [false, 'INVALID_INPUT']);
  assert.deepEqual((({ ok, error }) => [ok, error])(await refused(await download(doc, a.id, { instance: 'p99' }))), [false, 'TARGET_NOT_FOUND']);
  // AI 키는 파일을 직접 받지 못한다
  assert.equal((await download(doc, a.id, {}, aiKey)).status, 403);

  // 두 번째 화면으로 옮기면 instance 를 빼면 p2 다. p1 의 파일은 p2 에서 거절하고, 보기만 하는 p1 에서는 된다
  await secondScreen(doc);
  const fromP2 = await refused(await download(doc, a.id));
  assert.deepEqual([fromP2.reason, fromP2.details], ['file_not_used', { file: a.id }]);
  assert.match(fromP2.summary, /No record of screen p2 points/);
  const fromP1 = await download(doc, a.id, { instance: 'p1' });
  assert.equal(fromP1.status, 200);
  assert.ok(Buffer.from(await fromP1.arrayBuffer()).equals(wavBytes(5)));
  // p2 가 스스로 가리키면 p2 에서 되고, p1 에서는 그 파일을 가리키지 않으므로 거절한다
  await op(doc, [{ op: 'note.add', input: { text: b.id } }]);
  const ok = await download(doc, b.id, { instance: 'p2' });
  assert.equal(ok.status, 200);
  assert.ok(Buffer.from(await ok.arrayBuffer()).equals(encodePng(6, 6)));
  assert.equal((await refused(await download(doc, b.id, { instance: 'p1' }))).reason, 'file_not_used');
  // 다른 참여자(AI)의 아직 합쳐지지 않은 변경은 사람의 화면이 얹어 그리므로, 그 변경이 가리키는 파일도 사람의 화면에서 받는다
  const c = await upload(doc, 'c.wav', wavBytes(6));
  const aiOp = await engine.apply({ documentId: doc, participant: AI_ID, tool: { name: 'test' } }, { requestId: rid(), base: await latestOf(doc), steps: [{ op: 'note.add', input: { text: c.id } }] });
  assert.equal(aiOp.ok, true, JSON.stringify(aiOp));
  const fromAi = await download(doc, c.id);
  assert.equal(fromAi.status, 200, '화면이 그리는 상태에서 본다');
  await fromAi.arrayBuffer();
});

test('큰 파일: 원본이 있으면 보관소에서 흘려 준다. 사람이 지운 원본과 이 컴퓨터에 없는 원본은 그 사실을 적어 거절한다', async () => {
  const doc = await work('큰 파일 내려받기');
  const big = bigBytes(7);
  const f = await upload(doc, 'data.bin', big);
  assert.equal(f.large, true);
  await op(doc, [{ op: 'note.add', input: { text: f.id } }]);
  const res = await download(doc, f.id, { name: 'big copy.bin' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-length'), String(big.length));
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(big));
  // 코어는 큰 원본을 바이트로 모으지 않고 보관소의 흐름을 그대로 준다
  const direct = await new WorkFiles(engine, new Reads(engine)).download({ documentId: doc, participant: HUMAN_ID, tool: { name: 'host' } }, f.id, null, null);
  assert.ok(direct.body instanceof Readable && !Buffer.isBuffer(direct.body));
  assert.deepEqual([direct.bytes, direct.fileName], [big.length, 'data.bin']);
  (direct.body as Readable).destroy();

  // 사람이 원본을 지운 큰 파일(쓰이지 않을 때만 지운다)을 다시 가리키면 지웠다고 적어 거절한다
  await op(doc, [{ op: 'note.remove', input: { note: (await notes(doc)).find((x) => x.text === f.id)!.id } }]);
  assert.equal((await api(`/api/documents/${doc}/files/${f.id}/remove`, {})).removed, true);
  await op(doc, [{ op: 'note.add', input: { text: f.id } }]);
  const deleted = await refused(await download(doc, f.id));
  assert.deepEqual([deleted.ok, deleted.error, deleted.reason, deleted.details], [false, 'INVALID_STATE', 'original_removed', { file: f.id, fileName: 'data.bin', deleted: true }]);
  assert.match(deleted.summary, /The original of file-1 \(data\.bin\) was deleted, so it cannot be downloaded/);

  // 같은 저장소의 다른 작업이 같은 원본을 쓰면 보관소의 파일은 남는다. 그래도 지운 작업에서는 내려주지 않고, 다른 작업에서는 내려준다
  const shared = bigBytes(13);
  const keeper = await work('같은 원본을 쓰는 작업');
  const kf = await upload(keeper, 'shared.bin', shared);
  await op(keeper, [{ op: 'note.add', input: { text: kf.id } }]);
  const s = await upload(doc, 'shared.bin', shared);
  await op(doc, [{ op: 'note.add', input: { text: s.id } }]);
  await op(doc, [{ op: 'note.remove', input: { note: (await notes(doc)).find((x) => x.text === s.id)!.id } }]);
  assert.equal((await api(`/api/documents/${doc}/files/${s.id}/remove`, {})).removed, true);
  assert.equal(await storage.hasLargeFile(doc, createHash('sha256').update(shared).digest('hex')), true, '다른 작업 때문에 보관소에 남는다');
  await op(doc, [{ op: 'note.add', input: { text: s.id } }]);
  assert.deepEqual((({ reason, details }) => [reason, details?.deleted])(await refused(await download(doc, s.id))), ['original_removed', true]);
  const kept = await download(keeper, kf.id);
  assert.equal(kept.status, 200);
  assert.ok(Buffer.from(await kept.arrayBuffer()).equals(shared));

  // 줄은 원본이 있다고 하는데 이 컴퓨터에 없는 파일(원본 없이 옮긴 저장소). 큰 파일과 작은 파일 모두
  await storage.transaction(doc, async (tx) => {
    for (const [id, large] of [['file-80', true], ['file-81', false]] as const) {
      await tx.insertWorkFile({
        id, digest: `${large ? 'a' : 'b'}`.repeat(64), mediaType: 'application/octet-stream', kind: 'other', encoding: null, bytes: 10, fileName: `${id}.bin`,
        width: null, height: null, reducedKind: null, reduced: null, large, originalRemovedAt: null, keptUnusedAt: null, createdBy: HUMAN_ID, createdAt: '2026-12-01T00:00:00Z',
      });
    }
  });
  await op(doc, [{ op: 'note.add', input: { text: 'file-80' } }, { op: 'note.add', input: { text: 'file-81' } }]);
  for (const id of ['file-80', 'file-81']) {
    const missing = await refused(await download(doc, id));
    assert.deepEqual([missing.error, missing.reason, missing.details?.deleted], ['INVALID_STATE', 'original_removed', false], id);
    assert.match(missing.summary, /is not on this computer, so it cannot be downloaded/);
  }
});

/** host.js 에서 from 부터 to 앞까지. */
const HOST = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8');
function slice(from: string, to: string): string {
  const a = HOST.indexOf(from);
  const b = HOST.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
  return HOST.slice(a, b);
}

test('호스트 화면: 작업 폴더를 쓰지 않는 코어에서 downloadFile 은 코어가 정리한 이름으로 원본을 내려받고 { ok, fileName, bytes, mediaType, savedTo: download } 로 답한다. 거절은 던지지 않고 화면의 언어로 답하며, capabilities 의 files.download 는 주 화면과 보기 모두에 있다', async () => {
  const doc = await work('호스트 내려받기');
  const wav = wavBytes(8);
  const a = await upload(doc, 'Jump.wav', wav);
  const b = await upload(doc, 'b.wav', wavBytes(9));
  const big = await upload(doc, 'big.bin', bigBytes(11));
  await op(doc, [{ op: 'note.add', input: { text: a.id } }, { op: 'note.add', input: { text: big.id } }]);
  const code = [
    slice('async function api(path, init = {}) {', '\nfunction post(msg)'),
    slice('function refusalText(res) {', '\n/** 저장소의 알림(StorageView'),
    slice('async function downloadWorkFile(', '\nconst fileBand'),
    // 저장할 곳. 이 코어는 작업 폴더를 쓰지 않으므로(features.workFolder 가 false) 브라우저로 내려받는다(work-folder.md 12절 31번)
    slice('async function saveTarget(doc) {', '\n/**\n * 작업 폴더에 저장한 뒤의 상태 줄'),
    `const METHODS = {${slice('  async capabilities() {\n    if (!documentId)', '  /**\n   * 작업의 파일을 하나 더한다')}${slice('  downloadFile(params) {\n    return downloadWorkFile(documentId', '  /**\n   * 화면에서 지금 고른 것을 알린다')}};`,
    `const VIEW_METHODS = {${slice('  /** 보기도 내려받는다.', "};\n\nwindow.addEventListener('message', async (e) => {\n  if (!viewFrameEl")}};`,
    slice('function aiHoldsCursor() {', '\n\nlet cursorBusy'),
  ].join('\n');
  const saved: Array<{ blob: Blob; fileName: string }> = [];
  const statuses: Array<[string, boolean]> = [];
  let waits = 0;
  const env = vm.createContext({
    // api 의 다른 작업을 기다리는 표시(host-busy-note.test.ts 에서 본다)
    busyStart: () => null,
    busyEnd: () => undefined,
    ...koreanHost(),
    URLSearchParams,
    fetch: (p: string, init: RequestInit) => fetch(`${server.url}${p}`, init),
    key: humanKey,
    homeData: { features: { workFolder: false } },
    documentId: doc,
    shownInstance: 'p1',
    viewInstance: null,
    instancesState: null,
    frameEdit: null,
    frameRenders: true,
    localScreen: () => true,
    routineScreen: () => false,
    saveBlob: (blob: Blob, fileName: string) => saved.push({ blob, fileName }),
    setStatus: (text: string, bad = false) => statuses.push([text, bad]),
    startWait: () => (waits += 1),
    endWait: () => (waits -= 1),
  });
  vm.runInContext(code, env);
  const run = async (expr: string) => JSON.parse(JSON.stringify(await (vm.runInContext(expr, env) as Promise<unknown>)));

  const caps = await run('METHODS.capabilities()');
  assert.deepEqual(caps.files, { maxBytes: engine.fileLimits.maxBytes, largeBytes: LARGE, addFile: true, download: true, capture: true });
  // 이름을 주면 코어가 정리한 이름으로, 빼면 파일의 이름으로 내려받는다
  assert.deepEqual(await run(`METHODS.downloadFile({ file: '${a.id}', fileName: 'sounds/점프.WAV' })`), { ok: true, fileName: '점프.wav', bytes: wav.length, mediaType: 'audio/wav', savedTo: 'download' });
  assert.equal(saved.at(-1)!.fileName, '점프.wav');
  assert.ok(Buffer.from(await saved.at(-1)!.blob.arrayBuffer()).equals(wav), '받은 바이트를 그대로 내려받는다');
  assert.deepEqual(statuses.at(-1), ['점프.wav 을 내려받았습니다.', false]);
  assert.deepEqual(await run(`METHODS.downloadFile({ file: '${big.id}' })`), { ok: true, fileName: 'big.bin', bytes: LARGE + 5000, mediaType: 'application/octet-stream', savedTo: 'download' });
  assert.ok(Buffer.from(await saved.at(-1)!.blob.arrayBuffer()).equals(bigBytes(11)));
  // 커서가 AI 에게 있어도 내려받는다(작업을 바꾸지 않는다)
  vm.runInContext("instancesState = { cursor: { holder: 'ai' } }", env);
  assert.equal((await run(`METHODS.downloadFile({ file: '${a.id}' })`)).ok, true);
  assert.equal(saved.at(-1)!.fileName, 'Jump.wav');
  vm.runInContext('instancesState = null', env);
  // 가리키지 않는 파일은 던지지 않고 화면의 언어로 거절을 답하며 내려받지 않는다
  const count = saved.length;
  assert.deepEqual(await run(`METHODS.downloadFile({ file: '${b.id}' })`), {
    ok: false,
    error: 'PERMISSION_DENIED',
    summary: `이 화면이 쓰지 않는 파일 ${b.id} 은 내려받지 않습니다. 화면은 자기 record 가 가리키는 파일만 내려받습니다`,
  });
  assert.deepEqual(statuses.at(-1), [`내려받지 못했습니다: 이 화면이 쓰지 않는 파일 ${b.id} 은 내려받지 않습니다. 화면은 자기 record 가 가리키는 파일만 내려받습니다`, true]);
  assert.equal(saved.length, count);
  // 모양이 틀린 부름은 던진다
  await assert.rejects(async () => vm.runInContext(`METHODS.downloadFile({ file: '../x' })`, env), /file 은 작업의 파일 id/);
  await assert.rejects(async () => vm.runInContext(`METHODS.downloadFile({ file: '${a.id}', fileName: 5 })`, env), /fileName 은 내려받을 파일의 이름/);
  assert.equal(waits, 0, '기다림 표시는 늘 닫는다');

  // 사람이 원본을 지운 큰 파일은 그 사실을 화면의 언어로 답한다
  await op(doc, [{ op: 'note.remove', input: { note: (await notes(doc)).find((x) => x.text === big.id)!.id } }]);
  assert.equal((await api(`/api/documents/${doc}/files/${big.id}/remove`, {})).removed, true);
  await op(doc, [{ op: 'note.add', input: { text: big.id } }]);
  assert.deepEqual(await run(`METHODS.downloadFile({ file: '${big.id}' })`), { ok: false, error: 'INVALID_STATE', summary: 'big.bin 의 원본을 지워서 내려받을 수 없습니다' });

  // 보기 화면: 보는 인스턴스로 묻고, files.download 는 있되 addFile 은 없다. 보기가 닫혔으면 던진다
  await secondScreen(doc);
  vm.runInContext("shownInstance = 'p2'; viewInstance = { id: 'p1', kind: 'concept', title: '첫째' }", env);
  assert.deepEqual((await run('VIEW_METHODS.capabilities()')).files, { maxBytes: engine.fileLimits.maxBytes, largeBytes: LARGE, download: true });
  assert.equal((await run(`VIEW_METHODS.downloadFile({ file: '${a.id}' })`)).ok, true, '보기는 p1 의 파일을 받는다');
  assert.equal((await run(`METHODS.downloadFile({ file: '${a.id}' })`)).error, 'PERMISSION_DENIED', '주 화면(p2)은 p1 의 파일을 받지 않는다');
  vm.runInContext('viewInstance = null', env);
  await assert.rejects(async () => vm.runInContext(`VIEW_METHODS.downloadFile({ file: '${a.id}' })`, env), /보기가 닫혔습니다/);
});
