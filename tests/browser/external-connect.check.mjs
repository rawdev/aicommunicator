// 실제 호스트 화면과 실제 코어로 플러그인 화면에서 외부 연결 시작을 돌려 본다(032 44절). npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/external-connect.check.mjs
// 시험용 플러그인(check.connect)은 임시 폴더에 만든다. 논리는 스토리의 것을 쓰고, 화면은 connectExternal, externalState, chooseExternalOption 을
// 부르는 버튼 셋과 받은 답, external 알림의 수만 보인다. 연결 주소는 그 manifest 의 connect 에만 있다. 가짜 승인 서버와 Bearer 를 요구하는 가짜
// MCP 서버(tests/fixtures/oauth-servers.ts)를 띄우고, 승인 서버의 /authorize 는 바로 코어의 /oauth/callback 으로 돌려보내므로 브라우저가 연
// 새 창이 그대로 승인을 끝낸다. 호스트의 버튼은 CDP 의 실제 마우스 입력으로 눌러 사람의 클릭과 같게 한다(팝업 막기를 본다). Edge 나 Chrome 이
// 필요하다. 다른 곳에 있으면 AIC_BROWSER 에 경로를 적는다. AIC_SHOTS 에 폴더를 적으면 화면 사진을 남긴다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AI_ID, Auth, Engine, FileConnectionBook, FileSecretStore, HUMAN_ID, Links, openStorage, PluginRunner } from '../../packages/core/src/index.ts';
import { startCoreServer } from '../../packages/core/src/host/server.ts';
import { MESSAGE_TABLE_FORMAT } from '../../packages/manifest/src/index.ts';
import { LinkTestServer } from '../fixtures/link-server.ts';
import { FakeAuthServer, OAuthMcpServer } from '../fixtures/oauth-servers.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.AIC_PORT ?? 4461);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-external-connect-'));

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
const OPTIONS = {
  type: 'object',
  properties: {
    project: { type: 'string', enum: ['p-3f9a1c', 'p-77b02e'], 'x-aic-chosenBy': 'person', 'x-aic-labels': { 'p-3f9a1c': 'AiCommunicator', 'p-77b02e': '<img src=x onerror=alert(1)>스크래치' }, description: 'Where saves go.' },
  },
};
const as = new FakeAuthServer();
await as.listen();
const tool = new LinkTestServer({ description: { options: OPTIONS } });
const mcp = new OAuthMcpServer(tool, as);
await mcp.listen();
const connectUrl = `${mcp.base}/mcp?project=p1`;

// ---- 시험용 플러그인 ----
const pluginDir = path.join(tmp, 'check.connect');
fs.mkdirSync(path.join(pluginDir, 'dist'), { recursive: true });
fs.mkdirSync(path.join(pluginDir, 'ui'));
fs.mkdirSync(path.join(pluginDir, 'link'));
fs.copyFileSync(path.join(root, 'packages/plugin-story/dist/logic.js'), path.join(pluginDir, 'dist/logic.js'));
fs.writeFileSync(path.join(pluginDir, 'link/messages.json'), JSON.stringify({ format: MESSAGE_TABLE_FORMAT, version: '1.0.0', messages: { busy: { text: 'The server is busy.' } } }));
fs.writeFileSync(
  path.join(pluginDir, 'manifest.json'),
  JSON.stringify({
    id: 'check.connect',
    version: '0.1.0',
    dataVersion: 1,
    title: 'Connect Check',
    logic: 'dist/logic.js',
    ui: 'ui/index.html',
    requires: { os: 'any', external: [{ name: 'Recorder', kind: 'mcp', account: 'free', install: false, connect: { connection: 'recorder', url: connectUrl, title: 'Recorder', messages: 'link/messages.json' } }] },
  }),
);
fs.writeFileSync(
  path.join(pluginDir, 'ui/index.html'),
  `<!doctype html><meta charset="utf-8"><body>
<button id="connect">connect</button> <button id="state">state</button> <button id="choose">choose</button>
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
document.getElementById('connect').onclick = () => show(call('connectExternal', { name: 'Recorder' }));
document.getElementById('state').onclick = () => show(call('externalState', { name: 'Recorder' }));
document.getElementById('choose').onclick = () => show(call('chooseExternalOption', { name: 'Recorder', field: 'project' }));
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
const OTHER = { other: { transport: 'stdio', command: 'node', args: ['other.js'] } };
fs.writeFileSync(connectionsFile, JSON.stringify(OTHER, null, 2));
engine.connections = new FileConnectionBook(connectionsFile);
const links = new Links(engine, { secrets: new FileSecretStore(path.join(dataDir, 'secrets.json')), timeoutMs: 5000 });
const made = await engine.createDocument({ participant: AI_ID }, { title: '외부 연결 시작 확인', plugin: 'check.connect' });
const doc = made.documentId;
const human = { documentId: doc, participant: HUMAN_ID };
const server = await startCoreServer({ engine, auth, plugins, port: PORT, links });
const external = async () => (await fetch(`${server.url}/api/documents/${doc}/external?instance=p1&name=Recorder`, { headers: { authorization: `Bearer ${humanKey}` } })).json();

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
  // 보기는 외부 연결 화면(호스트가 그림)만 열므로 iframe 은 주 화면의 플러그인 화면 하나다
  if (m.method === 'Target.attachedToTarget' && m.params.targetInfo.type === 'iframe') {
    frameSession = m.params.sessionId;
    send('Runtime.enable', {}, frameSession);
  }
};
/** 새로 열린 창(page)들의 주소. 브라우저의 목록에서 읽는다. 브라우저가 스스로 여는 창(edge://, chrome://)은 뺀다. */
const otherPages = async () =>
  (await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json()).filter((t) => t.type === 'page' && t.id !== mainTarget.id && !/^(edge|chrome):/.test(t.url));
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
/** 플러그인 화면 안에서 식을 돈다. */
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

try {
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
  await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });
  await waitFor(() => inFrame(`!!document.getElementById('connect')`), '플러그인 화면');
  await waitFor(async () => (await evaluate(`typeof documentId === 'string' && documentId`)) === doc, '작업이 열림');

  await step('확인 창의 [취소]: 연결 정의 파일이 그대로이고 새 창이 열리지 않으며 화면은 cancelled 를 받는다', async () => {
    const before = fs.readFileSync(connectionsFile, 'utf8');
    const pages = (await otherPages()).map((p) => p.id);
    await inFrame(`document.getElementById('connect').click()`);
    await waitFor(dialogOpen, '확인 창');
    await shot('01-확인-창');
    await clickHost('#dialogCancel');
    await waitFor(async () => (await out())?.reason === 'cancelled', '취소의 답');
    assert.equal(fs.readFileSync(connectionsFile, 'utf8'), before);
    const opened = (await otherPages()).filter((p) => !pages.includes(p.id));
    assert.deepEqual(opened.map((p) => p.url), [], '새 창이 열리지 않았다');
  });

  await step('확인 창의 [연결]: 플러그인, 만든 곳, 연결 이름, 호스트, 전체 주소를 보이고, 그 클릭으로 연 새 창이 승인 주소로 가 승인을 끝낸다. 코어가 설명을 다시 읽어 화면이 external 알림을 받고, 상태에 고르는 칸이 있다. 화면의 답에 승인 주소가 없다', async () => {
    await clearOut();
    const extBefore = Number(await inFrame(`document.getElementById('ext').textContent`));
    await inFrame(`document.getElementById('connect').click()`);
    await waitFor(dialogOpen, '확인 창');
    const text = await evaluate(`document.getElementById('dialog').textContent`);
    for (const s of ['Connect Check (check.connect)', '확인 안 됨', '연결 이름: recorder', `주소의 호스트: ${new URL(mcp.base).host}`, `전체 주소: ${connectUrl}`, '이 주소로 작업의 결과물을 보낼 수 있게 됩니다']) assert.ok(text.includes(s), `확인 창에 ${s} 가 없다: ${text}`);
    assert.equal(await evaluate(`document.getElementById('dialogOk').textContent`), '연결');
    await clickHost('#dialogOk');
    await waitFor(async () => (await out())?.ok === true, '연결의 답').catch(async (e) => {
      throw new Error(`${e.message}: ${JSON.stringify(await out())}, 상태 줄: ${await evaluate(`document.getElementById('status')?.textContent`)}`);
    });
    const answer = await out();
    assert.deepEqual(Object.keys(answer).sort(), ['ok', 'state']);
    assert.ok(!JSON.stringify(answer).includes(as.base) && !JSON.stringify(answer).includes(mcp.base), '화면의 답에 승인 주소나 연결 주소가 있다');
    assert.deepEqual(JSON.parse(fs.readFileSync(connectionsFile, 'utf8')), { ...OTHER, recorder: { transport: 'http', url: connectUrl, title: 'Recorder', messages: 'messages/recorder.json' } });
    // 새 창이 승인 서버에 갔다가 코어의 돌아오는 주소로 왔다. 승인이 끝나면 코어가 설명을 다시 읽는다
    await waitFor(async () => (await otherPages()).some((p) => p.url.includes('/oauth/callback')), '새 창의 승인');
    assert.equal(as.authorizeRequests.length, 1, '승인 화면을 한 번 열었다');
    await waitFor(async () => (await external()).state.described === true, '승인 뒤 설명 읽기');
    await waitFor(async () => Number(await inFrame(`document.getElementById('ext').textContent`)) > extBefore, 'external 알림');
    await clearOut();
    await inFrame(`document.getElementById('state').click()`);
    await waitFor(async () => (await out())?.described === true, '상태 읽기');
    const state = await out();
    assert.deepEqual(state, { ok: true, connection: 'recorder', storage: 'Default', defined: true, instance: state.instance, approval: 'none', signedIn: true, described: true, choices: [{ field: 'project', note: 'Where saves go.', chosen: null, chosenLabel: null }] });
    for (const p of await otherPages()) await fetch(`http://127.0.0.1:${DEBUG}/json/close/${p.id}`);
  });

  await step('목록 창: 호스트가 값과 이름을 글자로 보이고, 고른 값이 외부 연결 화면(보기)에도 보인다', async () => {
    await clearOut();
    await inFrame(`document.getElementById('choose').click()`);
    await waitFor(dialogOpen, '목록 창');
    const options = await evaluate(`[...document.querySelectorAll('#dialogExtra select option')].map((o) => [o.value, o.textContent])`);
    assert.deepEqual(options, [['', '고르지 않음'], ['p-3f9a1c', 'AiCommunicator (p-3f9a1c)'], ['p-77b02e', '<img src=x onerror=alert(1)>스크래치 (p-77b02e)']]);
    assert.equal(await evaluate(`document.querySelectorAll('#dialog img').length`), 0, '이름의 태그가 요소가 되지 않는다');
    await shot('02-목록-창');
    await evaluate(`(() => { const s = document.querySelector('#dialogExtra select'); s.value = 'p-77b02e'; s.dispatchEvent(new Event('change')); return true; })()`);
    await clickHost('#dialogOk');
    await waitFor(async () => (await out())?.ok === true, '고르기의 답');
    assert.deepEqual(await out(), { ok: true, chosen: 'p-77b02e', chosenLabel: '<img src=x onerror=alert(1)>스크래치' });
    const link = (await external()).state.instance;
    await evaluate(`openView(${JSON.stringify(link)}), true`);
    await waitFor(async () => (await evaluate(`document.querySelector('#viewBody [data-person-select="project"]')?.value`)) === 'p-77b02e', '보기의 고른 값');
    await shot('03-보기');
    const chosen = (await links.readLink(human, { instance: link })).personOptions[0].chosen;
    assert.equal(chosen, 'p-77b02e');
  });

  await step('이미 있는 연결의 로그인: 확인 창 없이 "로그인 [열기]" 작은 창이 뜨고, 그 클릭으로 연 새 창이 승인을 끝낸다', async () => {
    // 토큰을 무르고 다시 받기도 실패하게 해 승인이 다시 필요하게 만든다
    as.revokeAll();
    as.failRefresh = true;
    await clearOut();
    await inFrame(`document.getElementById('connect').click()`);
    await waitFor(dialogOpen, '로그인 창');
    assert.equal(await evaluate(`document.getElementById('dialogText').textContent`), 'Recorder 로그인');
    assert.equal(await evaluate(`document.getElementById('dialogOk').textContent`), '열기');
    const authorizeBefore = as.authorizeRequests.length;
    await clickHost('#dialogOk');
    await waitFor(async () => (await out())?.ok === true, '연결의 답');
    await waitFor(async () => as.authorizeRequests.length > authorizeBefore, '새 창의 승인 화면');
    await waitFor(async () => (await external()).state.approval === 'none', '승인이 끝남');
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
