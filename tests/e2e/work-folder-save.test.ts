// 사람의 저장은 작업 폴더로(work-folder.md 12절 31번, 15절 12번, rawdev 2026-12-03 "mp4의 결과물 저장 하니까 별도 폴더가 뜨네. 그냥 지정된 폴더에
// 넣어줘. 없다면 aic에 이야기해서 폴더 선택하게 해줘", "결과 저장에서 내려받는 형식도 필요없어"). 코어 쪽은 POST .../folder/save 의 { file } 과
// { output, requireFolder } 를 실제 서버로 보고, 화면 쪽은 host.js 의 downloadFile, saveOutput, 결과물 탭의 [폴더에 저장] 을 vm 으로 돌려 같은 서버에
// 붙여 본다. 작업 폴더 창(confirmDialog)은 시험이 닫거나 경로를 넣는 가짜다. 파일을 쓰는 플러그인은 시험용 패키지(tests/fixtures/file-fixture.ts)이고
// 글이 파일 id 와 똑같은 쪽지가 그 파일을 가리킨다. 큰 파일의 기준은 낮춰(64KB) 본다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { WorkFolders } from '../../packages/core/src/files/folder.ts';
import { stopPngRenderer } from '../../packages/core/src/render/png.ts';
import { runner } from '../conformance/helpers.ts';
import { fileFixture } from '../fixtures/file-fixture.ts';
import { encodePng } from '../fixtures/image-encode.ts';
import { koreanHost } from './host-lang.ts';

const COMPUTER = 'cdef0123'.repeat(4);
const LARGE = 64 * 1024;
/** 작업의 첫 화면(p1)의 폴더. 그 화면의 저장이 든다(work-folder.md 12절 33번). */
const SCREEN = 'aic-screens/aic.fixture-files/p1';
let storage: Storage;
let server: CoreServer;
let engine: Engine;
let aiKey: string;
let humanKey: string;
let dataDir: string;
/** 데이터 폴더 밖의 시험 폴더(사람의 프로젝트 폴더 흉내). */
let outside: string;
let n = 0;
const rid = () => `wfsave-${(n += 1)}`;
const plugins = new Map([fileFixture].map((p) => [p.manifest.id, p]));

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-work-folder-save-data-'));
  outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-work-folder-save-out-')));
  storage = await openStorage(`sqlite:${path.join(dataDir, 'aic.sqlite')}`);
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  engine = new Engine(storage, runner, plugins);
  engine.fileLimits = { ...engine.fileLimits, largeBytes: LARGE };
  engine.workFolders = new WorkFolders(engine, { data: dataDir, computer: COMPUTER, settleMs: 150, settleMaxMs: 1200 });
  server = await startCoreServer({ engine, auth, plugins, port: 0, openFolder: () => true });
});

after(async () => {
  await server.close();
  await storage.close();
  stopPngRenderer();
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

const api = async (p: string, body?: unknown, key = humanKey) => {
  const res = await fetch(`${server.url}${p}`, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, ...(await res.json()) };
};
const upload = async (doc: string, name: string, bytes: Buffer) => {
  const res = await fetch(`${server.url}/api/documents/${doc}/files?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/octet-stream' }, body: new Uint8Array(bytes) });
  const out = await res.json();
  assert.equal(out.ok, true, JSON.stringify(out));
  return out.file as { id: string; location: string; path?: string; fileName: string };
};
const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;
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
const saveFile = (doc: string, body: Record<string, unknown>, key = humanKey) => api(`/api/documents/${doc}/folder/save`, body, key);
const defaultDir = (doc: string) => path.join(dataDir, 'works', doc);
/** 작은 파일(DB 에 든다). */
const wav = (seed: number) => Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt '), Buffer.alloc(200, seed)]);
/** 큰 파일의 기준을 넘는 바이트(작업 폴더의 aic-files 에 든다). */
const big = (seed: number) => Buffer.alloc(LARGE + 4096, seed);

test('작업의 파일 저장(POST .../folder/save { file }): 폴더가 없으면 기본 폴더를 만들지 않고 folder_not_set 이다. 폴더가 있으면 그 화면의 폴더(aic-screens/<플러그인 id>/<인스턴스 id>)에 쓰고, 같은 바이트면 다시 쓰지 않으며, 다른 파일이면 " (2)" 다', async () => {
  const doc = await work('파일 저장');
  const f = await upload(doc, 'jump.wav', wav(1));
  assert.equal(f.location, 'db');
  await op(doc, [{ op: 'note.add', input: { text: f.id } }]);
  // 폴더가 없으면 거절하고 만들지 않는다
  const unset = await saveFile(doc, { file: f.id });
  assert.deepEqual([unset.ok, unset.reason], [false, 'folder_not_set'], JSON.stringify(unset));
  assert.match(unset.summary, /no folder was made/);
  assert.equal(fs.existsSync(defaultDir(doc)), false, '저장이 기본 폴더를 만들지 않는다');
  // 폴더를 정하면 그 화면(instance 를 빼면 편집 인스턴스 p1)의 폴더에 원본을 쓴다
  const dir = path.join(outside, 'file-save');
  assert.equal((await api(`/api/documents/${doc}/folder`, { path: dir })).ok, true);
  const saved = await saveFile(doc, { file: f.id });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.deepEqual([saved.file, saved.fileName, saved.path, saved.full_path, saved.bytes, saved.renamed, saved.already], [f.id, 'jump.wav', `${SCREEN}/jump.wav`, path.join(dir, ...SCREEN.split('/'), 'jump.wav'), wav(1).length, false, undefined]);
  assert.equal(saved.mediaType, 'audio/wav');
  assert.ok(fs.readFileSync(saved.full_path).equals(wav(1)));
  // 다시 저장해도 같은 바이트면 다시 쓰지 않고 그 경로를 준다(사본이 늘지 않는다)
  const again = await saveFile(doc, { file: f.id });
  assert.deepEqual([again.ok, again.path, again.already], [true, `${SCREEN}/jump.wav`, true]);
  assert.deepEqual(fs.readdirSync(path.join(dir, ...SCREEN.split('/'))), ['jump.wav']);
  assert.equal(fs.existsSync(path.join(dir, 'aic-outputs')), false, '화면의 저장은 aic-outputs 에 쓰지 않는다');
  // 이름을 주면 코어가 정리한 그 이름이다
  const named = await saveFile(doc, { file: f.id, name: 'sounds/점프.WAV' });
  assert.deepEqual([named.fileName, named.path], ['점프.wav', `${SCREEN}/점프.wav`]);
  // 사람이 고친 같은 이름의 파일은 덮어쓰지 않는다
  fs.writeFileSync(path.join(dir, ...SCREEN.split('/'), 'jump.wav'), 'edited by the person');
  const renamed = await saveFile(doc, { file: f.id });
  assert.deepEqual([renamed.path, renamed.renamed], [`${SCREEN}/jump (2).wav`, true]);
  assert.equal(fs.readFileSync(path.join(dir, ...SCREEN.split('/'), 'jump.wav'), 'utf8'), 'edited by the person');
  // 그 화면의 record 가 가리키지 않는 파일은 내려받기처럼 거절하고 쓰지 않는다
  const other = await upload(doc, 'other.wav', wav(2));
  const unused = await saveFile(doc, { file: other.id });
  assert.deepEqual([unused.ok, unused.error, unused.reason], [false, 'PERMISSION_DENIED', 'file_not_used']);
  assert.equal(fs.existsSync(path.join(dir, ...SCREEN.split('/'), 'other.wav')), false);
  // AI 키는 폴더 경로를 쓰지 못한다. 틀린 모양은 거절이다
  assert.equal((await saveFile(doc, { file: f.id }, aiKey)).status, 403);
  assert.equal((await saveFile(doc, { file: 3 })).error, 'INVALID_INPUT');
  assert.equal((await saveFile(doc, { file: '../x' })).error, 'INVALID_INPUT');
});

test('작업의 파일 저장: 이미 작업 폴더에 있는 큰 파일(aic-files)은 다시 쓰지 않고 그 경로를 준다', async () => {
  const doc = await work('큰 파일 저장');
  const dir = path.join(outside, 'big-save');
  assert.equal((await api(`/api/documents/${doc}/folder`, { path: dir })).ok, true);
  const clip = await upload(doc, 'clip.mp4', big(3));
  assert.deepEqual([clip.location, clip.path], ['folder', 'aic-files/clip.mp4']);
  await op(doc, [{ op: 'note.add', input: { text: clip.id } }]);
  const out = await saveFile(doc, { file: clip.id, name: 'final.mp4' });
  assert.deepEqual([out.ok, out.already, out.path, out.fileName, out.full_path], [true, true, 'aic-files/clip.mp4', 'clip.mp4', path.join(dir, 'aic-files', 'clip.mp4')], JSON.stringify(out));
  assert.equal(fs.existsSync(path.join(dir, 'aic-screens')), false, '화면의 폴더에 사본을 만들지 않는다');
  // 폴더의 파일이 없어졌으면 그렇다고 거절한다
  fs.rmSync(path.join(dir, 'aic-files', 'clip.mp4'));
  const gone = await saveFile(doc, { file: clip.id });
  assert.deepEqual([gone.ok, gone.reason], [false, 'folder_file_missing'], JSON.stringify(gone));
});

test('결과물 저장(POST .../folder/save { output, requireFolder }): 폴더가 없으면 만들지 않고 folder_not_set 이다. 같은 결과물을 다시 저장하거나 같은 내용을 다시 저장해도 사본이 늘지 않는다. 폴더에만 둔 큰 결과물은 그 경로다', async () => {
  const doc = await work('결과물 저장');
  const out1 = await api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'svg' });
  assert.equal(out1.ok, true, JSON.stringify(out1));
  const unset = await saveFile(doc, { output: out1.output, requireFolder: true });
  assert.deepEqual([unset.ok, unset.reason], [false, 'folder_not_set'], JSON.stringify(unset));
  assert.equal(fs.existsSync(defaultDir(doc)), false, '저장이 기본 폴더를 만들지 않는다');
  assert.equal((await saveFile(doc, { output: out1.output, requireFolder: true }, aiKey)).status, 403);
  const dir = path.join(outside, 'output-save');
  assert.equal((await api(`/api/documents/${doc}/folder`, { path: dir })).ok, true);
  const first = await saveFile(doc, { output: out1.output, requireFolder: true });
  assert.deepEqual([first.ok, first.path, first.full_path, first.renamed], [true, `${SCREEN}/files.svg`, path.join(dir, ...SCREEN.split('/'), 'files.svg'), false], JSON.stringify(first));
  // 같은 결과물을 다시, 그리고 같은 내용의 새 결과물을 저장해도 같은 이름에 쓴다
  assert.equal((await saveFile(doc, { output: out1.output, requireFolder: true })).path, `${SCREEN}/files.svg`);
  const out2 = await api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'svg' });
  assert.equal((await saveFile(doc, { output: out2.output, requireFolder: true })).path, `${SCREEN}/files.svg`);
  assert.deepEqual(fs.readdirSync(path.join(dir, ...SCREEN.split('/'))), ['files.svg']);
  // 10MB 를 넘어 폴더에만 쓴 결과물(시험은 기준을 낮춘다)은 사본을 쓰지 않고 그 경로다
  const before = engine.fileLimits;
  engine.fileLimits = { ...before, largeBytes: 10 };
  let bigOut: Record<string, unknown>;
  try {
    bigOut = await api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'html' });
  } finally {
    engine.fileLimits = before;
  }
  assert.equal(bigOut.path, `${SCREEN}/page.html`, JSON.stringify(bigOut));
  const already = await saveFile(doc, { output: bigOut.output, requireFolder: true });
  assert.deepEqual([already.ok, already.already, already.path], [true, true, `${SCREEN}/page.html`]);
});

// ---- 화면: host.js 의 downloadFile, saveOutput, 결과물 탭의 [폴더에 저장] ----
const HOST = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
function slice(from: string, to: string): string {
  const a = HOST.indexOf(from);
  const b = HOST.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
  return HOST.slice(a, b);
}

/** 작업 폴더를 쓰는 코어에 붙인 화면 조각. dialog 는 작업 폴더 창이 열리면 부르고, 답이 [정하기] 를 눌렀는지다. */
function screen(doc: string, dialog: (d: { extra: string; input: { value: string } }) => boolean) {
  const code = [
    slice('async function api(path, init = {}) {', '\nfunction post(msg)'),
    slice('function refusalText(res) {', '\n/** 저장소의 알림(StorageView'),
    slice('async function downloadWorkFile(', '\nconst fileBand'),
    slice('async function chooseWorkFolder(doc, opts = {}) {', '\n/**\n * 작업 폴더를 이 컴퓨터의 파일 관리자로 연다'),
    slice('/**\n * 결과물 하나를 작업 폴더 안의 그 결과물을 낸 화면의 폴더', '\nfunction renderOutputs() {'),
    `const METHODS = {${slice('  downloadFile(params) {\n    return downloadWorkFile(documentId', '  /**\n   * 화면에서 지금 고른 것을 알린다')}${slice('  async saveOutput(params) {', '\n  },\n')}\n  },\n};`,
  ].join('\n');
  const seen = {
    dialogs: [] as string[],
    statuses: [] as Array<{ text: string; bad: boolean; action: { label: string; run: () => unknown; attrs: Record<string, unknown> } | null }>,
    downloads: 0,
    opened: [] as unknown[][],
  };
  const env = vm.createContext({
    // api 의 다른 작업을 기다리는 표시(host-busy-note.test.ts 에서 본다)
    busyStart: () => null,
    busyEnd: () => undefined,
    ...koreanHost(),
    URLSearchParams,
    fetch: (p: string, init: RequestInit) => fetch(`${server.url}${p}`, init),
    key: humanKey,
    documentId: doc,
    shownInstance: 'p1',
    renderedRevs: new Set<string>(),
    homeData: { features: { workFolder: true, openFolder: true, pickFolder: false } },
    fileReads: new Map(),
    h: (tag: string, attrs: Record<string, unknown>, ...children: unknown[]) => (tag === 'input' ? { tag, attrs, value: attrs.value } : { tag, attrs, children }),
    button: (label: string, run: () => unknown, _cls?: string, attrs: Record<string, unknown> = {}) => ({ button: label, run, attrs }),
    confirmDialog: async (_title: string, _list: unknown, opts: { extra: unknown; focus: { value: string } }) => {
      const extra = JSON.stringify(opts.extra);
      seen.dialogs.push(extra);
      return dialog({ extra, input: opts.focus });
    },
    setStatus: (text: string, bad = false, _wrap = false, action = null) => seen.statuses.push({ text, bad, action }),
    startWait: () => {},
    endWait: () => {},
    // 작업 폴더를 쓰는 코어는 브라우저로 내려받지 않는다
    saveBlob: () => (seen.downloads += 1),
    downloadOutput: async () => {
      seen.downloads += 1;
      return 0;
    },
    reducedNote: () => '',
    refreshOutputs: async () => {},
    refreshFolderBand: async () => {},
    forgetFiles: () => {},
    workTitleOf: (id: string) => id,
    openWorkFolder: (...a: unknown[]) => seen.opened.push(a),
  });
  vm.runInContext(code, env);
  const run = async (expr: string) => JSON.parse(JSON.stringify(await (vm.runInContext(expr, env) as Promise<unknown>)));
  return { env, seen, run };
}

test('호스트 화면: 폴더가 없으면 downloadFile 과 saveOutput 이 작업 폴더 창을 먼저 열고, 닫으면 아무것도 저장하지 않으며, 폴더를 정하면 그 폴더 안의 이 화면의 폴더에 저장한다. 브라우저로 내려받지 않는다', async () => {
  const doc = await work('화면 저장');
  const f = await upload(doc, 'jump.wav', wav(4));
  await op(doc, [{ op: 'note.add', input: { text: f.id } }]);
  const dir = path.join(outside, 'screen-save');
  let setFolder = false;
  const { env, seen, run } = screen(doc, (d) => {
    if (!setFolder) return false;
    d.input.value = dir;
    return true;
  });

  // 1. 창을 닫으면 저장하지 않는다
  assert.deepEqual(await run(`METHODS.downloadFile({ file: '${f.id}' })`), { ok: false, cancelled: true, summary: '작업 폴더를 정하지 않아 저장하지 않았습니다' });
  assert.equal(seen.dialogs.length, 1);
  assert.match(seen.dialogs[0], /저장하려면 먼저 이 작업의 작업 폴더를 정해야 합니다/);
  assert.equal(seen.statuses.at(-1)!.text, '작업 폴더를 정하지 않아 저장하지 않았습니다');
  const base = await latestOf(doc);
  (env.renderedRevs as Set<string>).add(base);
  assert.deepEqual(await run(`METHODS.saveOutput({ base: '${base}', format: 'svg' })`), { ok: false, cancelled: true, summary: '작업 폴더를 정하지 않아 저장하지 않았습니다' });
  assert.equal(seen.dialogs.length, 2);
  assert.deepEqual((await api(`/api/documents/${doc}/outputs`)).outputs, [], '창을 닫으면 결과물을 DB 에도 저장하지 않는다');
  assert.equal(fs.existsSync(defaultDir(doc)), false, '기본 폴더를 만들지 않는다');
  assert.equal(fs.existsSync(dir), false);

  // 2. 폴더를 정하면 이어서 저장한다
  setFolder = true;
  const file = await run(`METHODS.downloadFile({ file: '${f.id}', fileName: 'Jump.wav' })`);
  assert.deepEqual(file, { ok: true, fileName: 'Jump.wav', bytes: wav(4).length, mediaType: 'audio/wav', path: `${SCREEN}/Jump.wav`, savedTo: 'folder' });
  assert.equal((await api(`/api/documents/${doc}/folder`)).folder, dir, '창에서 정한 폴더');
  assert.ok(fs.readFileSync(path.join(dir, ...SCREEN.split('/'), 'Jump.wav')).equals(wav(4)));
  // 상태 줄에 전체 경로와 [폴더 열기](이 화면의 폴더. 경로는 코어가 인스턴스로 짓는다)
  const st = seen.statuses.at(-1)!;
  assert.equal(st.text, `Jump.wav 을 작업 폴더에 저장했습니다: ${path.join(dir, ...SCREEN.split('/'), 'Jump.wav')}`);
  assert.equal(st.action?.label, '폴더 열기');
  st.action!.run();
  assert.deepEqual(seen.opened, [[doc, undefined, 'p1']]);
  assert.equal(st.action?.attrs['data-status-folder-open'], 'screen:p1');

  // 3. 폴더가 있으면 창을 열지 않고 저장한다
  const dialogs = seen.dialogs.length;
  const saved = await run(`METHODS.saveOutput({ base: '${base}', format: 'svg' })`);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.deepEqual([saved.fileName, saved.path, saved.savedTo], ['files.svg', `${SCREEN}/files.svg`, 'folder']);
  assert.ok(saved.output && saved.artifact, '결과물 id 와 결과물도 준다');
  assert.equal(seen.statuses.at(-1)!.text, `files.svg 을 작업 폴더에 저장했습니다: ${path.join(dir, ...SCREEN.split('/'), 'files.svg')}`);
  // 다시 저장해도 사본이 늘지 않는다
  assert.equal((await run(`METHODS.saveOutput({ base: '${base}', format: 'svg' })`)).path, `${SCREEN}/files.svg`);
  assert.equal((await run(`METHODS.downloadFile({ file: '${f.id}', fileName: 'Jump.wav' })`)).path, `${SCREEN}/Jump.wav`);
  assert.deepEqual(fs.readdirSync(path.join(dir, ...SCREEN.split('/'))).sort(), ['Jump.wav', 'files.svg']);
  assert.equal(seen.dialogs.length, dialogs, '폴더가 있으면 창을 열지 않는다');
  assert.equal(seen.downloads, 0, '브라우저로 내려받지 않는다');

  // 4. 거절은 던지지 않고 화면의 언어로 답한다
  const other = await upload(doc, 'other.wav', wav(5));
  const refused = await run(`METHODS.downloadFile({ file: '${other.id}' })`);
  assert.deepEqual([refused.ok, refused.error, refused.reason], [false, 'PERMISSION_DENIED', 'file_not_used']);
  assert.match(seen.statuses.at(-1)!.text, /^작업 폴더에 저장하지 못했습니다: 이 화면이 쓰지 않는 파일/);
});

test('호스트 화면: 결과물 탭의 [폴더에 저장] 도 폴더가 없으면 창을 먼저 열고, 닫으면 쓰지 않으며, 정하면 쓴다. 코어가 경로를 거절하면 저장하지 않는다', async () => {
  const doc = await work('결과물 탭 저장');
  const out = await api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'svg' });
  assert.equal(out.ok, true);
  const dir = path.join(outside, 'tab-save');
  let answer: 'close' | 'broad' | 'set' = 'close';
  const { env, seen } = screen(doc, (d) => {
    if (answer === 'close') return false;
    // 드라이브 맨 위는 코어가 거절한다(folder_too_broad)
    d.input.value = answer === 'broad' ? path.parse(outside).root : dir;
    return true;
  });
  const save = () => vm.runInContext(`saveOutputToFolder({ id: '${out.output}', fileName: 'files.svg' })`, env) as Promise<void>;
  await save();
  assert.equal(seen.dialogs.length, 1);
  assert.equal(seen.statuses.at(-1)!.text, '작업 폴더를 정하지 않아 저장하지 않았습니다');
  assert.equal(fs.existsSync(defaultDir(doc)), false);
  answer = 'broad';
  await save();
  assert.equal(seen.statuses.at(-1)!.bad, true);
  assert.match(seen.statuses.at(-1)!.text, /너무 넓은 폴더/);
  assert.equal((await api(`/api/documents/${doc}/folder`)).folder, null);
  answer = 'set';
  await save();
  assert.equal(seen.statuses.at(-1)!.text, `files.svg 을 작업 폴더에 저장했습니다: ${path.join(dir, ...SCREEN.split('/'), 'files.svg')}`);
  assert.ok(fs.existsSync(path.join(dir, ...SCREEN.split('/'), 'files.svg')));
  assert.equal(seen.downloads, 0);
});

test('호스트 화면: 작은 그림 파일도 같은 규칙이고, 작업 폴더를 쓰지 않는 코어(features.workFolder 가 false)는 지금처럼 브라우저로 내려받는다', async () => {
  const doc = await work('폴더 없는 코어');
  const pic = await upload(doc, 'dot.png', encodePng(4, 4));
  await op(doc, [{ op: 'note.add', input: { text: pic.id } }]);
  const { env, seen, run } = screen(doc, () => false);
  env.homeData = { features: { workFolder: false } };
  const here = engine.workFolders;
  engine.workFolders = null;
  try {
    const got = await run(`METHODS.downloadFile({ file: '${pic.id}' })`);
    assert.deepEqual([got.ok, got.savedTo, got.path], [true, 'download', undefined]);
    assert.equal(seen.downloads, 1);
    assert.equal(seen.dialogs.length, 0, '창을 열지 않는다');
  } finally {
    engine.workFolders = here;
  }
});
