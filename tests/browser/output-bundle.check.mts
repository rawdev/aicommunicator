// 패키지의 고정 파일(assets 의 { key, bundle })을 넣어 저장한 HTML 을 디스크에서 실제 브라우저로 열어, 스크립트가 쪽의 CSP 아래에서 도는지 본다
// (rawdev 2026-12-15, memos-and-files.md 8절 11번). npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/output-bundle.check.mts
// 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다. 포트는 AIC_PORT, 기본 4486, 브라우저 조종은 그 다음 번호).
// 플러그인은 tests/fixtures/bundle-fixture.ts 다. 스크립트 하나는 묶은 플러그인의 한도(5MB) 가까이 크다. 사람의 키로 저장하고 내려받아 file:// 로 연다.
// 끝의 둘은 견주기다. sha256 이 다른 파일과 CR 줄 끝의 파일은 브라우저가 실행하지 않는다. 코어가 저장할 때 둘을 거절하는 까닭이다(bundled.ts).
// Edge 나 Chrome 이 필요하다. 다른 곳에 있으면 AIC_BROWSER 에 경로를 적는다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, PluginRunner, type OperationOk, type RecordId } from '../../packages/core/src/index.ts';
import { startCoreServer } from '../../packages/core/src/host/server.ts';
import { bundleFixture, scriptSha } from '../fixtures/bundle-fixture.ts';

process.env.AIC_NO_BROWSER = '1';
const PORT = Number(process.env.AIC_PORT ?? 4486);
const DEBUG = PORT + 1;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-output-bundle-check-'));

const browserPath = [
  process.env.AIC_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => p && fs.existsSync(p));
if (!browserPath) {
  console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다');
  process.exit(2);
}

// ---- 코어 ----
const runner = await PluginRunner.create();
// 쪽의 스크립트와 부분의 스크립트. 저마다 문서에 표시를 남긴다. 글에 $& 와 한글과 asset:viewer 가 든다
const PAGE_SCRIPT = `(function () {\n  // $& 한글 asset:viewer\n  document.documentElement.setAttribute('data-page', String(document.querySelectorAll('p').length));\n})();\n/* ${'v'.repeat(5 * 1024 * 1024 - 4096)} */\n`;
const PART_SCRIPT = "(function () {\n  document.querySelectorAll('[data-aic-part]').forEach(function (p) { p.setAttribute('data-started', JSON.parse(p.querySelector('[data-aic-data]').textContent).instance); });\n})();\n";
const page = bundleFixture(tmp, { viewer: PAGE_SCRIPT });
const part = bundleFixture(tmp, { id: 'aic.fixture-bundle-two', viewer: PART_SCRIPT });
const plugins = new Map([page, part].map((p) => [p.manifest.id, p]));
const storage = await openStorage('sqlite::memory:');
const auth = new Auth(storage);
await auth.ensureDefaults();
const humanKey = await auth.issue(HUMAN_ID);
const engine = new Engine(storage, runner, plugins);
const server = await startCoreServer({ engine, auth, plugins, port: PORT });
const api = async (p: string, body?: unknown) =>
  (await fetch(`${server.url}${p}`, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })).json();
const latest = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest;
let n = 0;
async function note(doc: string, text: string) {
  const r = await api(`/api/documents/${doc}/operations`, { requestId: `check-${(n += 1)}`, base: await latest(doc), instance: 'p1', steps: [{ op: 'note.add', input: { text } }] });
  assert.equal(r.ok, true, JSON.stringify(r));
}
/** 저장하고 내려받아 디스크에 쓴다. 파일의 경로를 돌려준다. */
async function saved(doc: string, name: string): Promise<string> {
  const out = await api(`/api/documents/${doc}/outputs`, { base: await latest(doc), format: 'html' });
  assert.equal(out.ok, true, JSON.stringify(out).slice(0, 500));
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${out.output}/file`, { headers: { authorization: `Bearer ${humanKey}` } });
  const file = path.join(tmp, name);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return file;
}

// ---- 브라우저 ----
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, 'about:blank'], { stdio: 'ignore' });
let list: Array<{ type: string; webSocketDebuggerUrl: string }> = [];
for (let i = 0; i < 150; i += 1) {
  try {
    list = (await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json()) as typeof list;
    if (list.find((t) => t.type === 'page')) break;
  } catch {
    // 아직 켜지는 중이다
  }
  await sleep(100);
}
const ws = new WebSocket(list.find((t) => t.type === 'page')!.webSocketDebuggerUrl);
await new Promise<void>((r) => {
  ws.onopen = () => r();
});
let seq = 0;
const waits = new Map<number, (m: { error?: { message: string }; result?: unknown }) => void>();
let problems: string[] = [];
let loaded = () => {};
const send = (method: string, params: Record<string, unknown> = {}) =>
  new Promise<any>((resolve, reject) => {
    const i = (seq += 1);
    waits.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id: i, method, params }));
  });
ws.onmessage = (e) => {
  const m = JSON.parse(String(e.data));
  if (m.id) {
    waits.get(m.id)?.(m);
    waits.delete(m.id);
  } else if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  else if (m.method === 'Log.entryAdded') problems.push(`${m.params.entry.level}: ${m.params.entry.text}`);
  else if (m.method === 'Page.loadEventFired') loaded();
};
/** 파일을 열고 다 읽은 뒤 문서의 표시를 읽는다. 문제는 콘솔의 오류와 CSP 위반이다. */
async function open(file: string): Promise<{ page: string | null; parts: Array<string | null>; problems: string[] }> {
  problems = [];
  const done = new Promise<void>((r) => {
    loaded = r;
  });
  await send('Page.navigate', { url: pathToFileURL(file).href });
  await done;
  await sleep(200);
  const r = await send('Runtime.evaluate', {
    expression: "({ page: document.documentElement.getAttribute('data-page'), parts: [...document.querySelectorAll('[data-aic-part]')].map((p) => p.getAttribute('data-started')) })",
    returnByValue: true,
  });
  return { ...r.result.value, problems };
}
const step = async (name: string, fn: () => Promise<void>) => {
  await fn();
  console.log(`통과: ${name}`);
};

try {
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Log.enable');
  const doc = (await api('/api/documents', { title: '고정 파일', plugin: page.manifest.id })).documentId as string;
  await note(doc, '</script><script>alert(1)</script> $& asset:viewer');
  let plain = '';

  await step('패키지의 고정 스크립트(5MB 가까이)를 넣은 파일이 자기 CSP 아래에서 돈다', async () => {
    plain = await saved(doc, 'plain.html');
    assert.ok(fs.statSync(plain).size > 5 * 1024 * 1024 - 4096);
    assert.deepEqual(await open(plain), { page: '2', parts: [], problems: [] });
  });

  await step('다른 화면을 넣은 쪽에서 쪽의 스크립트와 부분의 스크립트가 모두 돈다', async () => {
    for (const title of ['둘째', '셋째']) {
      // 화면을 더하는 일은 AI 가 한다(MCP 의 add_instance). 여기서는 같은 엔진을 바로 부른다
      const r = await engine.addInstance({ documentId: doc, participant: AI_ID, tool: { name: 'check' } }, { requestId: `check-${(n += 1)}`, base: await latest(doc), package: part.manifest.id, title });
      assert.equal(r.ok, true, JSON.stringify(r));
      await note(doc, (r as OperationOk & { instance: RecordId }).instance);
    }
    const got = await open(await saved(doc, 'composed.html'));
    assert.deepEqual([got.parts, got.problems], [['p2', 'p3'], []]);
    assert.ok(Number(got.page) >= 2, String(got.page));
  });

  await step('견주기: CSP 의 sha256 이 다르면 브라우저가 실행하지 않는다', async () => {
    const other = path.join(tmp, 'other-hash.html');
    fs.writeFileSync(other, fs.readFileSync(plain, 'utf8').replace(scriptSha(PAGE_SCRIPT), scriptSha('old')));
    const got = await open(other);
    assert.equal(got.page, null);
    assert.ok(got.problems.some((p) => /Content Security Policy/.test(p)), JSON.stringify(got.problems));
  });

  await step('견주기: CR 줄 끝의 스크립트는 파일의 sha256 을 적어도 실행하지 않는다(브라우저가 LF 로 바꿔 읽는다)', async () => {
    const crlf = "document.documentElement.setAttribute('data-page', 'ran');\r\n";
    const make = (script: string) => `<!doctype html><meta http-equiv="Content-Security-Policy" content="script-src 'sha256-${scriptSha(script)}'"><script>${script}</script>`;
    const file = path.join(tmp, 'crlf.html');
    fs.writeFileSync(file, make(crlf));
    const got = await open(file);
    assert.equal(got.page, null);
    assert.ok(got.problems.some((p) => /Content Security Policy/.test(p)), JSON.stringify(got.problems));
    fs.writeFileSync(file, make(crlf.replace('\r\n', '\n')));
    assert.deepEqual(await open(file), { page: 'ran', parts: [], problems: [] });
  });
  console.log('모두 통과');
} finally {
  await send('Browser.close').catch(() => undefined);
  ws.close();
  if (browser.exitCode === null) await Promise.race([new Promise((r) => browser.once('exit', r)), sleep(5000)]);
  browser.kill();
  await server.close();
  await storage.close();
  // 브라우저가 프로필 파일을 놓을 때까지 잠깐 다시 해 본다
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
