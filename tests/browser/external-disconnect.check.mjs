// 실제 호스트 화면과 실제 코어로 외부 연결 로그아웃을 돌려 본다(032 46.5절, 46.6절, 46.7절 8번). npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/external-disconnect.check.mjs
// 시험용 플러그인(check.disconnect)은 임시 폴더에 만든다. 논리는 스토리의 것을 쓰고, 화면은 disconnectExternal, externalState, capabilities 를 부르는
// 버튼과 받은 답, external 알림의 수만 보인다. 가짜 승인 서버(토큰 철회 끝점이 있다)와 Bearer 를 요구하는 가짜 MCP 서버(tests/fixtures/oauth-servers.ts)를
// 띄우고, 연결과 로그인은 코어의 HTTP 입구로 미리 마친다. 화면은 영어로 켠다(032 46.6절 3번의 글). 호스트의 버튼은 CDP 의 실제 마우스 입력으로 눌러
// 사람의 클릭과 같게 한다. Edge 나 Chrome 이 필요하다. 다른 곳에 있으면 AIC_BROWSER 에 경로를 적는다. AIC_SHOTS 에 폴더를 적으면 화면 사진을 남긴다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AI_ID, Auth, Engine, FileConnectionBook, FileSecretStore, HUMAN_ID, Links, openStorage, PluginRunner } from '../../packages/core/src/index.ts';
import { startCoreServer } from '../../packages/core/src/host/server.ts';
import { LinkTestServer } from '../fixtures/link-server.ts';
import { FakeAuthServer, OAuthMcpServer } from '../fixtures/oauth-servers.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.AIC_PORT ?? 4463);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-external-disconnect-'));

const browserPath = [
  process.env.AIC_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean).find((p) => fs.existsSync(p));
if (!browserPath) {
  console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다');
  process.exit(2);
}

// ---- 가짜 승인 서버와 MCP 서버 ----
const as = new FakeAuthServer({ revocation: 'ok' });
await as.listen();
const tool = new LinkTestServer();
const mcp = new OAuthMcpServer(tool, as);
await mcp.listen();
const connectUrl = `${mcp.base}/mcp`;

// ---- 시험용 플러그인 ----
const pluginDir = path.join(tmp, 'check.disconnect');
fs.mkdirSync(path.join(pluginDir, 'dist'), { recursive: true });
fs.mkdirSync(path.join(pluginDir, 'ui'));
fs.copyFileSync(path.join(root, 'packages/plugin-story/dist/logic.js'), path.join(pluginDir, 'dist/logic.js'));
fs.writeFileSync(
  path.join(pluginDir, 'manifest.json'),
  JSON.stringify({
    id: 'check.disconnect',
    version: '0.1.0',
    dataVersion: 1,
    title: 'Disconnect Check',
    logic: 'dist/logic.js',
    ui: 'ui/index.html',
    requires: { os: 'any', external: [{ name: 'Recorder', kind: 'mcp', account: 'free', install: false, connect: { connection: 'recorder', url: connectUrl, title: 'Recorder' } }] },
  }),
);
fs.writeFileSync(
  path.join(pluginDir, 'ui/index.html'),
  `<!doctype html><meta charset="utf-8"><body>
<button id="disconnect">disconnect</button> <button id="state">state</button> <button id="caps">caps</button>
<pre id="out"></pre><div>external: <span id="ext">0</span></div>
<script>
let nextId = 1;
const waiting = new Map();
const call = (method, params) => new Promise((resolve, reject) => {
  const id = nextId++;
  waiting.set(id, { resolve, reject });
  parent.postMessage({ aic: 1, id, method, params }, '*');
});
window.addEventListener('message', (e) => {
  if (e.source !== parent) return;
  const d = e.data;
  if (typeof d !== 'object' || d === null || d.aic !== 1) return;
  if (d.event === 'external') { const el = document.getElementById('ext'); el.textContent = String(Number(el.textContent) + 1); return; }
  if (d.event) return;
  const w = waiting.get(d.id);
  if (!w) return;
  waiting.delete(d.id);
  if (d.error) w.reject(new Error(d.error)); else w.resolve(d.result);
});
const show = (p) => p.then((r) => { document.getElementById('out').textContent = JSON.stringify(r); }, (err) => { document.getElementById('out').textContent = 'error: ' + err.message; });
document.getElementById('disconnect').onclick = () => show(call('disconnectExternal', { name: 'Recorder' }));
document.getElementById('state').onclick = () => show(call('externalState', { name: 'Recorder' }));
document.getElementById('caps').onclick = () => show(call('capabilities').then((c) => c.external));
parent.postMessage({ aic: 1, event: 'ready' }, '*');
</script>`,
);

// ---- 코어 ----
const runner = await PluginRunner.create();
const plugin = runner.load(pluginDir);
const plugins = new Map([[plugin.manifest.id, plugin]]);
const storage = await openStorage('sqlite::memory:');
const auth = new Auth(storage);
await auth.ensureDefaults();
const humanKey = await auth.issue(HUMAN_ID);
const engine = new Engine(storage, runner, plugins);
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(dataDir);
const connectionsFile = path.join(dataDir, 'connections.json');
fs.writeFileSync(connectionsFile, '{}');
engine.connections = new FileConnectionBook(connectionsFile);
const secretsFile = path.join(dataDir, 'secrets.json');
const links = new Links(engine, { secrets: new FileSecretStore(secretsFile), timeoutMs: 5000 });
const made = await engine.createDocument({ participant: AI_ID }, { title: 'Logout check', plugin: 'check.disconnect' });
const doc = made.documentId;
const server = await startCoreServer({ engine, auth, plugins, port: PORT, links, language: 'en' });
const call = async (p, body) =>
  (await fetch(`${server.url}${p}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })).json();
const latest = () => storage.transaction(doc, async (t) => (await t.latestRevision()));
const loginOf = () => (fs.existsSync(secretsFile) ? JSON.parse(fs.readFileSync(secretsFile, 'utf8')).recorder?.oauthByStorage?.Default : undefined);
/** 코어의 HTTP 입구로 연결하고(사람이 확인 창에서 [연결] 을 누른 것과 같다) 승인을 끝낸다. */
async function signIn() {
  const out = await call(`/api/documents/${doc}/external`, { requestId: `c-${Date.now()}`, base: await latest(), instance: 'p1', name: 'Recorder', confirmed: true });
  assert.equal(out.ok, true, JSON.stringify(out));
  if (out.approval?.url) assert.equal((await fetch(await as.approve(out.approval.url), { redirect: 'manual' })).status, 200);
  for (let i = 0; i < 100 && !loginOf()?.tokens; i += 1) await sleep(50);
  assert.ok(loginOf()?.tokens, '로그인하지 못했다');
  return out.state.instance;
}
const link = await signIn();

// ---- 브라우저 ----
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, 'about:blank'], { stdio: 'ignore' });
let list;
for (let i = 0; i < 150; i += 1) {
  try {
    list = await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json();
    if (list.find((t) => t.type === 'page')) break;
  } catch {}
  await sleep(100);
}
const mainTarget = list.find((t) => t.type === 'page');
const ws = new WebSocket(mainTarget.webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let seq = 0;
const waits = new Map();
const problems = [];
/** 플러그인 화면(sandbox iframe 은 따로 도는 프로세스다)의 CDP 세션. 그 안의 버튼을 누를 때 쓴다. */
let frameSession = null;
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const i = (seq += 1);
  waits.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
  ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
});
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) { waits.get(m.id)?.(m); waits.delete(m.id); return; }
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  if (m.method === 'Page.javascriptDialogOpening') problems.push(`대화 상자가 열렸다: ${m.params.message}`);
  if (m.method === 'Target.attachedToTarget' && m.params.targetInfo.type === 'iframe') {
    frameSession = m.params.sessionId;
    send('Runtime.enable', {}, frameSession);
  }
};
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
const inFrame = async (expression) => {
  if (!frameSession) throw new Error('플러그인 화면이 아직 없다');
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, frameSession);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
/** 호스트 화면의 요소를 실제 마우스로 누른다(사람의 클릭과 같은 user activation). */
const clickHost = async (selector) => {
  const [x, y] = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
};
async function waitFor(check, what, ms = 10000) {
  const end = Date.now() + ms;
  let last = null;
  for (;;) {
    if (await check().catch((e) => ((last = e), false))) return;
    if (Date.now() > end) throw new Error(`기다리다 끝남: ${what}${last ? ` (${last.message})` : ''}`);
    await sleep(100);
  }
}
const out = async () => {
  const text = await inFrame(`document.getElementById('out').textContent`);
  return text.startsWith('error:') ? text : text ? JSON.parse(text) : null;
};
const clearOut = () => inFrame(`document.getElementById('out').textContent = ''`);
const dialogOpen = () => evaluate(`!document.getElementById('dialog').hidden`);
const dialogText = () => evaluate(`({ text: document.getElementById('dialogText').textContent, lines: [...document.querySelectorAll('#dialogList li')].map((li) => li.textContent), ok: document.getElementById('dialogOk').textContent })`);

const results = [];
const step = async (name, fn) => {
  await fn();
  results.push(name);
  console.log(`통과: ${name}`);
};
const shot = async (name) => {
  if (!process.env.AIC_SHOTS) return;
  fs.mkdirSync(process.env.AIC_SHOTS, { recursive: true });
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(process.env.AIC_SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
};

/** 이 화면에서 기본 저장소의 이름(영어 화면은 기본 SQLite 를 Local 로 보인다). 확인 창의 글을 맞출 때 쓴다. */
let storageLabel = null;

try {
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
  await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });
  await waitFor(() => inFrame(`!!document.getElementById('disconnect')`), '플러그인 화면');
  await waitFor(async () => (await evaluate(`typeof documentId === 'string' && documentId`)) === doc, '작업이 열림');
  storageLabel = await evaluate(`storageLabelOf('Default')`);

  await step('capabilities: 주 화면의 플러그인 화면은 external 의 connect 와 disconnect 가 true 다', async () => {
    await clearOut();
    await inFrame(`document.getElementById('caps').click()`);
    await waitFor(async () => (await out()) !== null, 'capabilities 의 답');
    assert.deepEqual(await out(), { connect: true, disconnect: true });
    await clearOut();
    await inFrame(`document.getElementById('state').click()`);
    await waitFor(async () => (await out())?.ok === true, '상태 읽기');
    const state = await out();
    assert.deepEqual([state.storage, state.signedIn, state.approval], ['Default', true, 'none']);
  });

  await step('플러그인 화면의 disconnectExternal: 호스트의 확인 창이 저장소 한 줄과 함께 뜨고, 사람이 누르기 전에는 지우지 않는다. [Cancel] 이면 cancelled 이고 로그인은 그대로다', async () => {
    await clearOut();
    await inFrame(`document.getElementById('disconnect').click()`);
    await waitFor(dialogOpen, '로그아웃 확인 창');
    await shot('01-logout-dialog');
    const d = await dialogText();
    assert.equal(d.text, `Log out of Recorder in storage ${storageLabel}`);
    assert.deepEqual(d.lines, [`This sign-in is used only for storage ${storageLabel}.`, 'The connection and the chosen settings stay. Sign in again to use it.']);
    assert.equal(d.ok, 'Log out');
    // 플러그인 화면의 클릭은 호스트 창을 누르지 못한다. 창이 떠 있는 동안 로그인은 그대로다
    await sleep(300);
    assert.ok(loginOf()?.tokens, '누르기 전에 지웠다');
    await clickHost('#dialogCancel');
    await waitFor(async () => (await out())?.reason === 'cancelled', '취소의 답');
    assert.ok(loginOf()?.tokens, '취소했는데 지웠다');
    assert.equal(as.revocationRequests.length, 0);
  });

  await step('플러그인 화면의 disconnectExternal: [Log out] 을 누르면 이 저장소의 로그인을 지우고 토큰 철회를 한 번 부른다. 화면은 { ok, connection, storage, revoked } 와 external 알림을 받는다', async () => {
    await clearOut();
    const extBefore = Number(await inFrame(`document.getElementById('ext').textContent`));
    await inFrame(`document.getElementById('disconnect').click()`);
    await waitFor(dialogOpen, '로그아웃 확인 창');
    await clickHost('#dialogOk');
    await waitFor(async () => (await out())?.ok === true, '로그아웃의 답');
    assert.deepEqual(await out(), { ok: true, connection: 'recorder', storage: 'Default', revoked: true });
    assert.equal(loginOf(), undefined, '로그인을 지우지 않았다');
    assert.equal(as.revocationRequests.length, 1);
    await waitFor(async () => Number(await inFrame(`document.getElementById('ext').textContent`)) > extBefore, 'external 알림');
    await clearOut();
    await inFrame(`document.getElementById('state').click()`);
    await waitFor(async () => (await out())?.ok === true, '상태 읽기');
    assert.equal((await out()).signedIn, false);
    assert.equal(fs.readFileSync(connectionsFile, 'utf8').includes('"recorder"'), true, '연결 정의는 그대로다');
  });

  await step('외부 연결 기본 화면: 로그인했으면 저장소 한 줄과 [Log out] 이 있고, 같은 확인 창으로 지운다. 지운 뒤에는 [Log out] 이 없다', async () => {
    await signIn();
    // 사람이 외부 연결 화면으로 옮긴다
    const moved = await call(`/api/documents/${doc}/switch`, { requestId: `s-${Date.now()}`, base: await latest(), to: link });
    assert.equal(moved.switched, true, JSON.stringify(moved));
    await waitFor(async () => (await evaluate(`document.querySelector('#linkView [data-login]')?.dataset.login ?? null`)) === 'signed-in', '외부 연결 화면의 로그인 줄');
    assert.equal(await evaluate(`document.querySelector('#linkView [data-login] span').textContent`), `This sign-in is used only for storage ${storageLabel}.`);
    assert.equal(await evaluate(`document.querySelector('#linkView [data-logout]').textContent`), 'Log out');
    await shot('02-link-screen');
    await clickHost('#linkView [data-logout]');
    await waitFor(dialogOpen, '로그아웃 확인 창');
    assert.equal((await dialogText()).text, `Log out of recorder in storage ${storageLabel}`);
    await clickHost('#dialogOk');
    await waitFor(async () => loginOf() === undefined, '로그인 지우기');
    await waitFor(async () => (await evaluate(`document.querySelector('#linkView [data-login]')?.dataset.login ?? null`)) === 'signed-out', '로그아웃한 줄');
    assert.equal(await evaluate(`document.querySelectorAll('#linkView [data-logout]').length`), 0);
    assert.equal(as.revocationRequests.length, 2);
  });

  await step('보기(view)의 외부 연결 화면에는 저장소 한 줄만 있고 [Log out] 이 없다', async () => {
    await signIn();
    await evaluate(`openView(${JSON.stringify(link)}), true`);
    await waitFor(async () => (await evaluate(`document.querySelector('#viewBody [data-login]')?.dataset.login ?? null`)) === 'signed-in', '보기의 로그인 줄');
    assert.equal(await evaluate(`document.querySelectorAll('#viewBody [data-logout]').length`), 0);
    assert.ok(loginOf()?.tokens);
  });

  assert.deepEqual(problems, [], `브라우저 오류: ${problems.join(' / ')}`);
  console.log(`모두 통과(${results.length}단계)`);
} finally {
  ws.close();
  browser.kill();
  await server.close();
  await links.close();
  await mcp.close();
  await as.close();
  await storage.close();
  await sleep(300);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
