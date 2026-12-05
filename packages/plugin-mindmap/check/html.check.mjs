// 마인드맵의 HTML 파일(renderOutput 의 html, docs/ko/plugins/mindmap.md 8절)을 실제 코어로 저장하고, 내려받은 파일을 디스크에서 실제 브라우저로 열어 본다.
// npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-mindmap/check/html.check.mjs
// 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다. 포트는 AIC_PORT, 기본 4496).
// 그림은 AI 가 코어의 Engine 으로 만든다. 사람의 저장은 실제 호스트 화면의 [Save as HTML] 을 눌러 하고, AI 의 저장은 save_output 이 부르는
// ConceptScreens.saveOutputByAi 를 직접 부른다. 파일은 file:// 로 연다. Edge 나 Chrome 이 필요하다(AIC_BROWSER). 화면 사진은 AIC_SHOTS 의 폴더에 남긴다.
// 마지막 단계는 SDK 의 htmlPage 로 마인드맵 부분 둘과 그림 부분 하나를 글 사이에 엮은 쪽을 만들어, 문서 안의 부분이 휠과 누르기를 받는 규칙을 본다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, PluginRunner, Reads } from '../../core/src/index.ts';
import { startCoreServer } from '../../core/src/host/server.ts';
import { ConceptScreens, safeFileName } from '../../core/src/concept/concept.ts';
import { htmlPage } from '@aic/plugin-sdk/html-page';
import { htmlPicturePart } from '@aic/plugin-sdk/html-picture';
import { layoutMap } from '../src/layout.js';
import { mmSvgFile, mmViewerPart } from '../src/viewer.js';
import { HTML_SCRIPT, HTML_SCRIPT_SHA256 } from '../src/viewer-source.js';
import '../src/load.ts';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.AIC_PORT ?? 4496);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-mindmap-html-'));
const downloads = path.join(tmp, 'downloads');
fs.mkdirSync(downloads);
const shots = process.env.AIC_SHOTS ?? null;
if (shots) fs.mkdirSync(shots, { recursive: true });

const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find((p) => fs.existsSync(p));
if (!browserPath) { console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다'); process.exit(2); }

// ---- 코어와 그림 ----
const runner = await PluginRunner.create();
const plugin = runner.load(pluginDir);
const plugins = new Map([[plugin.manifest.id, plugin]]);
const storage = await openStorage('sqlite::memory:');
const auth = new Auth(storage);
await auth.ensureDefaults();
const humanKey = await auth.issue(HUMAN_ID);
const engine = new Engine(storage, runner, plugins);
const reads = new Reads(engine);
const concepts = new ConceptScreens(engine, reads);
const made = await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: 'HTML 파일 확인', plugin: 'aic.mindmap' });
const doc = made.documentId;
const ai = { documentId: doc, participant: AI_ID, tool: { name: 'check' } };
const latest = () => storage.transaction(doc, async (tx) => (await tx.latestRevision()));
// 가운데 주제에 </script> 를 넣어 파일 이름과 제목과 데이터 칸의 바꿔 적기를 실제 브라우저에서 본다
const CENTER = '새 소설 </script> 계획';
// 플러그인은 가운데 주제를 파일 이름으로 주고, 코어가 파일 이름에 쓸 수 없는 글자를 _ 로 바꿔 보관한다
const FILE_NAME = safeFileName(`${CENTER}.html`, 'html');
const built = await engine.apply(ai, { requestId: 'ai-1', base: await latest(), steps: [
  { op: 'node.add', as: '$c', input: { title: CENTER } },
  { op: 'node.add', as: '$a', input: { parent: '$c', title: '인물' } },
  { op: 'node.add', as: '$b', input: { parent: '$c', title: '장소' } },
  { op: 'node.add', as: '$e', input: { parent: '$c', title: '사건과 갈등', color: 'purple' } },
  { op: 'node.add', input: { parent: '$a', title: '주인공' } },
  { op: 'node.add', as: '$f', input: { parent: '$a', title: '적대자 <b>"그림자"</b> & 부하' } },
  { op: 'node.add', input: { parent: '$f', title: '부하 셋' } },
  { op: 'node.add', as: '$g', input: { parent: '$b', title: '항구 도시' } },
  { op: 'node.add', input: { parent: '$g', title: '등대' } },
  { op: 'node.add', input: { parent: '$b', title: '산속 마을' } },
  { op: 'node.add', input: { parent: '$e', title: '첫 번째 사건' } },
  { op: 'node.add', input: { parent: '$e', title: '배신' } },
  { op: 'link.add', input: { from: '$f', to: '$g', label: '지배한다' } },
] });
assert.equal(built.ok, true, JSON.stringify(built));
const ids = built.ids;
const nodeCount = 12;
// 아래 노드가 있는 노드. HTML 파일에서 누를 수 있는 것은 이것뿐이다
const parentIds = [ids.$c, ids.$a, ids.$b, ids.$e, ids.$f, ids.$g].sort();
const server = await startCoreServer({ engine, auth, plugins, port: PORT, language: 'en' });

// ---- 브라우저 ----
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, 'about:blank'], { stdio: 'ignore' });
let list;
for (let i = 0; i < 150; i += 1) { try { list = await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json(); if (list.find((t) => t.type === 'page')) break; } catch {} await sleep(100); }
const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let seq = 0;
const waits = new Map();
const sessions = new Set();
const problems = [];
const requests = [];
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const i = (seq += 1);
  waits.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
  ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
});
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) { waits.get(m.id)?.(m); waits.delete(m.id); return; }
  if (m.method === 'Target.attachedToTarget') {
    const s = m.params.sessionId;
    sessions.add(s);
    for (const x of ['Runtime.enable', 'Log.enable', 'Page.enable']) send(x, {}, s).catch(() => {});
    send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false }, s).catch(() => {});
  }
  if (m.method === 'Target.detachedFromTarget') sessions.delete(m.params.sessionId);
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon/.test(m.params.entry.url ?? '')) problems.push(`${m.params.entry.text}${m.params.entry.url ? ` (${m.params.entry.url})` : ''}`);
  // 쪽(page)이 낸 요청. 파일을 연 뒤에는 파일 하나뿐이어야 한다
  if (m.method === 'Network.requestWillBeSent' && !m.sessionId) requests.push(m.params.request.url);
};
await send('Runtime.enable');
await send('Page.enable');
await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true });
await send('Log.enable');
await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
const W = 1200;
const H = 800;
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });

async function waitFor(fn, what, ms = 10000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(100);
  }
  throw new Error(`기다리다 끝남: ${what}${last ? ` (${last.message})` : ''}`);
}
const main = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
async function inFrame(match, expression) {
  for (const s of [undefined, ...sessions]) {
    let tree;
    try { tree = await send('Page.getFrameTree', {}, s); } catch { continue; }
    const frames = [];
    const walk = (n) => { frames.push(n.frame); for (const c of n.childFrames ?? []) walk(c); };
    walk(tree.frameTree);
    for (const f of frames.filter(match)) {
      try {
        const { executionContextId } = await send('Page.createIsolatedWorld', { frameId: f.id, worldName: 'check' }, s);
        const r = await send('Runtime.evaluate', { expression, contextId: executionContextId, returnByValue: true, awaitPromise: true }, s);
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value;
      } catch (e) {
        if (/Cannot find|No frame|not found/i.test(e.message)) continue;
        throw e;
      }
    }
  }
  throw new Error('frame 을 찾지 못했다');
}
const mmFrame = (expr) => inFrame((f) => /\/plugin\/aic\.mindmap\/ui\//.test(f.url), expr);
const framePos = () => main(`(() => { const b = document.getElementById('view').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
const mouse = (type, p) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
async function clickAt(q) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, buttons: 0 }); await mouse('mousePressed', q); await mouse('mouseReleased', q); await sleep(150); }
async function dragPage(p, q) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, buttons: 0 });
  await mouse('mousePressed', p);
  for (let i = 1; i <= 8; i += 1) await mouse('mouseMoved', { x: p.x + ((q.x - p.x) * i) / 8, y: p.y + ((q.y - p.y) * i) / 8 });
  await mouse('mouseReleased', q);
  await sleep(150);
}
async function pluginPoint(selectorExpr, what) {
  const b = await waitFor(() => mmFrame(`(() => { const b = ${selectorExpr}; if (!b || b.disabled) return null; b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`), what);
  const f = await framePos();
  return { x: f.x + b.x, y: f.y + b.y };
}
const clickButton = async (label) => clickAt(await pluginPoint(`[...document.querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(label)} || x.getAttribute('aria-label') === ${JSON.stringify(label)})`, `${label} 버튼`));
const KEYS = { Enter: 13, ' ': 32 };
async function key(k) {
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k === ' ' ? 'Space' : k, windowsVirtualKeyCode: KEYS[k], nativeVirtualKeyCode: KEYS[k] });
  if (k === ' ') await send('Input.dispatchKeyEvent', { type: 'char', key: k, text: ' ' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k === ' ' ? 'Space' : k, windowsVirtualKeyCode: KEYS[k], nativeVirtualKeyCode: KEYS[k] });
  await sleep(150);
}
async function shot(name) {
  if (!shots) return;
  const s = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, name), Buffer.from(s.data, 'base64'));
  saved.push(path.join(shots, name));
}
const saved = [];

const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push(`통과: ${name}`);
  } catch (e) {
    results.push(`실패: ${name}: ${e.message}`);
    process.exitCode = 1;
  }
}

// ---- 저장 ----
let screenFile = null;
let screenBytes = null;

await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });

await step('화면의 [Save as HTML] 로 저장하면 코어가 보관하고, 호스트가 내려받은 파일이 보관한 것과 같다', async () => {
  await waitFor(async () => (await mmFrame(`document.querySelectorAll('[data-node]').length`)) === nodeCount, `화면이 노드 ${nodeCount}개를 그림`, 20000);
  const caps = await main('METHODS.capabilities()');
  assert.ok(caps.output.includes('html'), JSON.stringify(caps.output));
  await clickButton('Save as a file');
  assert.equal(await mmFrame(`document.getElementById('saveHtmlBtn').hidden`), false);
  assert.equal(await mmFrame(`document.getElementById('saveHtmlBtn').title`), 'One HTML file that opens by itself in a browser, even without the internet. Anyone who opens it can zoom and fold branches');
  await clickButton('Save as HTML');
  await waitFor(() => fs.readdirSync(downloads).some((f) => f.endsWith('.html') && fs.statSync(path.join(downloads, f)).size > 0), '내려받은 HTML 파일', 20000);
  await sleep(300);
  const name = fs.readdirSync(downloads).find((f) => f.endsWith('.html'));
  screenFile = path.join(downloads, name);
  screenBytes = fs.readFileSync(screenFile);
  const outputs = await storage.transaction(doc, (tx) => tx.outputs());
  assert.equal(outputs.length, 1);
  assert.deepEqual([outputs[0].format, outputs[0].mediaType, outputs[0].fileName, outputs[0].createdBy], ['html', 'text/html; charset=utf-8', FILE_NAME, HUMAN_ID]);
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${outputs[0].id}/file`, { headers: { authorization: `Bearer ${humanKey}` } });
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(screenBytes), '내려받은 바이트와 보관한 바이트가 같다');
  results.push(`알림: 호스트가 내려받은 파일 이름은 "${name}" 이고, 코어가 보관한 이름은 "${FILE_NAME}" 이다`);
});

let aiText = null;
await step('AI 의 save_output(format html)도 같은 파일을 보관하고, 내려받기 응답은 첨부와 막힌 CSP 와 nosniff 를 단다', async () => {
  const out = await concepts.saveOutputByAi(ai, null, { format: 'html' });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.fileName, FILE_NAME);
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${out.output}/file`, { headers: { authorization: `Bearer ${humanKey}` } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.match(res.headers.get('content-disposition') ?? '', /^attachment; filename="[^"]*\.html"; filename\*=UTF-8''/);
  assert.ok((res.headers.get('content-disposition') ?? '').endsWith(encodeURIComponent(FILE_NAME)));
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  const csp = res.headers.get('content-security-policy') ?? '';
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /\bsandbox\b/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  aiText = await res.text();
  assert.equal(aiText, screenBytes?.toString('utf8'), '화면의 저장과 AI 의 저장이 같은 기준에서 같은 바이트다');
  // html 은 보기를 받지 않는다
  const refused = await concepts.saveOutputByAi(ai, null, { format: 'html', view: { sequence: 'sq1' } });
  assert.equal(refused.ok, false);
  assert.equal(refused.error, 'UNSUPPORTED_CAPABILITY', JSON.stringify(refused));
  if (shots) { fs.writeFileSync(path.join(shots, 'mindmap.html'), aiText); saved.push(path.join(shots, 'mindmap.html')); }
});

// ---- 디스크의 파일을 연다 ----
const fileUrl = screenFile ? pathToFileURL(screenFile).href : null;
const view = () => main(`(() => { const v = document.querySelector('[data-aic-stage] > svg').getAttribute('viewBox').split(' ').map(Number); return { x: v[0], y: v[1], w: v[2], h: v[3], k: innerWidth / v[2] }; })()`);
const boxOf = (id) => main(`(() => { const g = document.querySelector('[data-node="${id}"]'); if (!g) return null; const r = g.querySelector('rect').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2, expanded: g.getAttribute('aria-expanded') }; })()`);
const drawn = () => main(`document.querySelectorAll('[data-aic-stage] rect').length - 1`);
const clickables = () => main(`[...document.querySelectorAll('[data-node]')].map((g) => g.getAttribute('data-node')).sort()`);
// 도구 줄의 버튼은 data-aic-act(zoom-in, zoom-out, fit, fold, unfold)로 찾는다
const barButton = async (act) => {
  const p = await main(`(() => { const r = document.querySelector('[data-aic-act="${act}"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await clickAt(p);
};
const near = (a, b, what, d = 1) => assert.ok(Math.abs(a - b) <= d, `${what}: ${a} 와 ${b}`);
let problemsBefore = 0;

await step('파일을 file:// 로 열면 CSP 아래에서 고정 스크립트가 돌아 모두 편 그림이 창에 맞게 보인다', async () => {
  assert.ok(fileUrl, '화면에서 저장한 파일이 있어야 한다');
  // 파일의 스크립트가 CSP 에 막히면 securitypolicyviolation 이 난다. 그것을 적어 둘 귀를 보는 쪽에만 단다
  await send('Page.addScriptToEvaluateOnNewDocument', { source: "window.__violations = []; document.addEventListener('securitypolicyviolation', (e) => window.__violations.push(e.violatedDirective + ' ' + e.blockedURI));", worldName: 'listen' });
  await send('Network.enable');
  problemsBefore = problems.length;
  requests.length = 0;
  await send('Page.navigate', { url: fileUrl });
  await waitFor(() => main(`document.readyState === 'complete' && document.body.classList.contains('aic-live')`), '파일의 보기가 켜짐', 10000);
  await sleep(300);
  assert.equal(await main(`document.title`), CENTER);
  assert.equal(await main(`document.querySelector('[data-aic-bar]').hidden`), false);
  assert.equal(await drawn(), nodeCount);
  assert.deepEqual(await clickables(), parentIds);
  assert.equal(await main(`document.querySelectorAll('[aria-expanded="false"]').length`), 0, '모두 편 채 시작한다');
  // 그림 전체가 창 안에 보인다
  const all = await main(`[...document.querySelectorAll('[data-aic-stage] rect')].slice(1).map((e) => e.getBoundingClientRect()).every((r) => r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight)`);
  assert.equal(all, true);
  // 가운데 주제의 글은 바꿔 적은 그대로 글자로 보인다
  assert.equal(await main(`document.querySelector('[data-node="${ids.$c}"] text').textContent`), CENTER);
  assert.equal(await main(`JSON.parse(document.querySelector('script[data-aic-data]').textContent).nodes.find((n) => n.parent === null).title`), CENTER);
  assert.equal(await main(`document.scripts.length`), 2);
  await shot('html-1-initial.png');
});

let fitView = null;
await step('휠로 확대하면 커서 아래 노드가 그 자리에 남는다', async () => {
  fitView = await view();
  const b = await boxOf(ids.$f);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.cx, y: b.cy, buttons: 0 });
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: b.cx, y: b.cy, deltaX: 0, deltaY: -300 });
  await sleep(200);
  const v = await view();
  assert.ok(v.k > fitView.k * 1.3, `배율 ${fitView.k} 에서 ${v.k}`);
  const a = await boxOf(ids.$f);
  near(a.cx, b.cx, '커서 아래 노드의 가로 자리', 2);
  near(a.cy, b.cy, '커서 아래 노드의 세로 자리', 2);
  await shot('html-2-wheel-zoom.png');
  await barButton('fit');
  assert.deepEqual(await view(), fitView);
});

await step('가지를 누르면 그 아래가 접혀 숨은 수를 적은 동그라미가 나오고, 누른 노드는 화면의 같은 자리에 남는다', async () => {
  const b = await boxOf(ids.$a);
  assert.equal(b.expanded, 'true');
  await clickAt({ x: b.cx, y: b.cy });
  const a = await boxOf(ids.$a);
  assert.equal(a.expanded, 'false');
  near(a.x, b.x, '누른 노드의 가로 자리');
  near(a.y, b.y, '누른 노드의 세로 자리');
  assert.equal(await drawn(), nodeCount - 3, '인물 아래 셋이 숨는다');
  assert.equal(await main(`document.querySelector('[data-node="${ids.$a}"] circle + text').textContent`), '3');
  assert.equal(await main(`document.activeElement && document.activeElement.getAttribute('data-node')`), ids.$a, '초점이 누른 노드에 남는다');
  await shot('html-3-fold-branch.png');
  // 초점을 둔 노드에서 Enter 로 다시 편다
  await key('Enter');
  assert.equal((await boxOf(ids.$a)).expanded, 'true');
  assert.equal(await drawn(), nodeCount);
  // Space 로 접고 다시 Space 로 편다
  await key(' ');
  assert.equal((await boxOf(ids.$a)).expanded, 'false');
  await key(' ');
  assert.equal((await boxOf(ids.$a)).expanded, 'true');
});

await step('[Fold all] 은 가운데를 뺀 모두를 접고 [Unfold all] 은 모두 편다. 가운데 주제는 같은 자리에 남는다', async () => {
  const c = await boxOf(ids.$c);
  await barButton('fold');
  assert.equal(await drawn(), 4, '가운데와 첫 단계 가지 셋');
  assert.deepEqual(await main(`[...document.querySelectorAll('[aria-expanded="false"]')].map((g) => g.getAttribute('data-node')).sort()`), [ids.$a, ids.$b, ids.$e].sort());
  const c2 = await boxOf(ids.$c);
  near(c2.x, c.x, '가운데의 가로 자리');
  near(c2.y, c.y, '가운데의 세로 자리');
  assert.equal(await main(`document.querySelector('[data-aic-act="fold"]').disabled`), true);
  await shot('html-4-fold-all.png');
  await barButton('unfold');
  assert.equal(await drawn(), nodeCount);
  assert.equal(await main(`document.querySelector('[data-aic-act="unfold"]').disabled`), true);
  await shot('html-5-unfold-all.png');
  // 가운데 주제를 접으면 가운데만 남는다
  const b = await boxOf(ids.$c);
  await clickAt({ x: b.cx, y: b.cy });
  assert.equal(await drawn(), 1);
  assert.equal(await main(`document.querySelector('[data-node="${ids.$c}"] circle + text').textContent`), String(nodeCount - 1));
  await shot('html-6-center-folded.png');
  await barButton('unfold');
  assert.equal(await drawn(), nodeCount);
});

await step('+ 와 - 는 가운데를 두고 1.25 배씩 바꾸고, 맞춤은 처음 보기로 돌아가며, 끌면 옮기고 끈 뒤에는 접지 않는다', async () => {
  await barButton('fit');
  const v0 = await view();
  await barButton('zoom-in');
  const v1 = await view();
  near(v1.k, v0.k * 1.25, '+', 1e-6);
  near(v1.x + v1.w / 2, v0.x + v0.w / 2, '+ 의 가운데', 1e-6);
  await barButton('zoom-in');
  await shot('html-7-zoom-in.png');
  await barButton('zoom-out');
  await barButton('zoom-out');
  near((await view()).k, v0.k, '-', 1e-6);
  await barButton('fit');
  assert.deepEqual(await view(), v0);
  // 빈 곳을 끌면 그림이 옮겨진다
  const before = await boxOf(ids.$b);
  await dragPage({ x: 40, y: H - 40 }, { x: 140, y: H - 90 });
  const after = await boxOf(ids.$b);
  near(after.x - before.x, 100, '끈 가로 거리');
  near(after.y - before.y, -50, '끈 세로 거리');
  // 노드 위에서 시작해 끌면 접지 않는다
  const a = await boxOf(ids.$a);
  await dragPage({ x: a.cx, y: a.cy }, { x: a.cx + 60, y: a.cy + 30 });
  assert.equal((await boxOf(ids.$a)).expanded, 'true');
  assert.equal(await main(`document.querySelector('[data-aic-stage]').classList.contains('aic-panning')`), false);
  await barButton('fit');
});

await step('파일을 연 뒤 요청은 파일 하나뿐이고, CSP 가 막은 것도 콘솔 오류도 없다', async () => {
  const other = requests.filter((u) => u !== fileUrl);
  assert.deepEqual(other, [], `파일 밖의 요청: ${other.join(', ')}`);
  results.push(`알림: 파일을 연 뒤 브라우저가 낸 요청 ${requests.length}개: ${requests.join(', ') || '(없음)'}`);
  const listen = await send('Page.createIsolatedWorld', { frameId: (await send('Page.getFrameTree')).frameTree.frame.id, worldName: 'listen' });
  const r = await send('Runtime.evaluate', { expression: 'JSON.stringify(window.__violations || null)', contextId: listen.executionContextId, returnByValue: true });
  assert.equal(r.result.value, '[]', 'CSP 위반');
  assert.deepEqual(problems.slice(problemsBefore), []);
});

await step('스크립트가 돌지 않으면(메일 미리보기 같은 곳) 같은 그림이 멈춘 채 보이고 도구 줄은 숨는다', async () => {
  await send('Emulation.setScriptExecutionDisabled', { value: true });
  await send('Page.navigate', { url: fileUrl });
  await waitFor(() => main(`document.readyState === 'complete'`), '파일을 다시 엶');
  await sleep(300);
  assert.equal(await main(`document.body.classList.contains('aic-live')`), false);
  assert.equal(await main(`getComputedStyle(document.querySelector('[data-aic-bar]')).display`), 'none');
  assert.equal(await drawn(), nodeCount);
  assert.equal(await main(`document.querySelectorAll('[data-node]').length`), 0, '멈춘 그림에는 누를 곳이 없다');
  await shot('html-8-no-script.png');
  await send('Emulation.setScriptExecutionDisabled', { value: false });
});

// ---- 여러 부분을 엮은 쪽 ----
// 나중에 코어가 여러 화면을 한 쪽으로 엮는다. 그때의 모양을 SDK 의 htmlPage 로 미리 만들어 본다. 마인드맵 부분 둘(SDK 의 htmlPart),
// 그림 부분 하나(SDK 의 htmlPicturePart, 마인드맵의 SVG 파일을 img 로), 그 사이의 글. 쪽이 창보다 길어 문서가 내려간다
const parts = () => main(`[...document.querySelectorAll('[data-aic-part]')].map((p) => ({ plugin: p.getAttribute('data-aic-part'), h: p.getBoundingClientRect().height, bar: !p.querySelector('[data-aic-bar]').hidden, live: p.classList.contains('aic-live'), active: p.classList.contains('aic-active'), rects: p.querySelectorAll('[data-aic-stage] rect').length }))`);
/** i 번째 부분을 창 가운데로 내리고 그 자리를 돌려준다. */
const partBox = (i) => main(`(() => { const p = document.querySelectorAll('[data-aic-part]')[${i}]; p.scrollIntoView({ block: 'center' }); const r = p.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; })()`);
/** i 번째 부분이 보는 곳. svg 는 viewBox, 그림은 img 의 transform 이다. */
const partView = (i) => main(`(() => { const s = document.querySelectorAll('[data-aic-part]')[${i}].querySelector('[data-aic-stage]'); const svg = s.querySelector('svg'); return svg ? svg.getAttribute('viewBox') : s.querySelector('img').style.transform; })()`);
const scrollY = () => main('scrollY');
async function wheelAt(p, deltaY, modifiers = 0) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, buttons: 0 });
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p.x, y: p.y, deltaX: 0, deltaY, modifiers });
  await sleep(400);
}
const partButton = async (i, act) => {
  const p = await main(`(() => { const r = document.querySelectorAll('[data-aic-part]')[${i}].querySelector('[data-aic-act="${act}"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await clickAt(p);
};
const scaleOf = (transform) => Number(/scale\(([\d.e+-]+)\)/.exec(transform)?.[1]);

await step('여러 부분을 엮은 쪽(마인드맵 둘, 그림 하나, 글): 부분마다 켜지고, 누르기 전의 휠은 문서를 내리며, Ctrl 과 함께거나 누른 뒤에는 그 부분만 확대한다', async () => {
  assert.ok(aiText, 'AI 가 저장한 파일이 있어야 한다');
  const data = JSON.parse(/<script type="application\/json" data-aic-data>([^<]*)<\/script>/.exec(aiText)[1]);
  const center = data.nodes.find((n) => n.parent === null);
  const small = { nodes: data.nodes.filter((n) => n.parent === null || n.parent === center.id), links: [] };
  const map = layoutMap(data.nodes, data.links, {});
  const filler = (n) => `<p class="filler">${'Text between the parts. '.repeat(n)}</p>`;
  const combined = htmlPage({
    title: 'Combined page',
    css: '.filler { margin: 16px 0; line-height: 1.6; } .tall { height: 900px; }',
    body: [
      '<h1>Combined page</h1>',
      filler(60),
      mmViewerPart({ title: CENTER, map, data, script: HTML_SCRIPT, hash: HTML_SCRIPT_SHA256 }),
      filler(60),
      htmlPicturePart({ src: `data:image/svg+xml;base64,${Buffer.from(mmSvgFile(map, 'check', false), 'utf8').toString('base64')}`, width: map.width, height: map.height, title: 'Picture of the map' }),
      filler(60),
      mmViewerPart({ title: 'Small map', map: layoutMap(small.nodes, [], {}), data: small, script: HTML_SCRIPT, hash: HTML_SCRIPT_SHA256 }),
      '<div class="tall"></div>',
    ],
  });
  const combinedFile = path.join(tmp, 'combined.html');
  fs.writeFileSync(combinedFile, combined);
  if (shots) { fs.writeFileSync(path.join(shots, 'combined.html'), combined); saved.push(path.join(shots, 'combined.html')); }
  const combinedUrl = pathToFileURL(combinedFile).href;
  const start = problems.length;
  requests.length = 0;
  await send('Page.navigate', { url: combinedUrl });
  await waitFor(() => main(`document.readyState === 'complete' && document.querySelectorAll('[data-aic-part].aic-live').length === 3`), '세 부분이 켜짐', 10000);
  await sleep(300);
  // 실행되는 스크립트는 플러그인마다 하나(마인드맵, 그림), 데이터 칸은 마인드맵 부분마다 하나다. 쪽 전체는 바꾸지 않는다
  assert.equal(await main(`[...document.scripts].filter((s) => !s.type).length`), 2);
  assert.equal(await main(`document.querySelectorAll('script[data-aic-data]').length`), 2);
  assert.equal(await main(`document.body.classList.contains('aic-live')`), false);
  const first = await parts();
  assert.deepEqual(first.map((p) => p.plugin), ['aic.mindmap', 'aic.picture', 'aic.mindmap']);
  for (const p of first) {
    assert.ok(p.h >= 200 && p.h <= 0.8 * H + 2, `부분의 높이 ${p.h}`);
    assert.deepEqual([p.bar, p.live, p.active], [true, true, false]);
  }
  results.push(`알림: 엮은 쪽의 부분 높이 ${first.map((p) => Math.round(p.h)).join(', ')} 픽셀(창 높이 ${H})`);
  const views = [await partView(0), await partView(1), await partView(2)];
  // 그림 부분은 처음에 그림 전체가 무대 안에 보인다
  assert.equal(await main(`(() => { const p = document.querySelectorAll('[data-aic-part]')[1]; p.scrollIntoView({ block: 'center' }); const s = p.querySelector('[data-aic-stage]').getBoundingClientRect(); const r = p.querySelector('img').getBoundingClientRect(); return r.left >= s.left - 1 && r.top >= s.top - 1 && r.right <= s.right + 1 && r.bottom <= s.bottom + 1 && r.width > 100; })()`), true, '그림 전체가 무대 안');
  await shot('html-9-combined.png');

  // 1. 누르기 전: 마인드맵 부분 위의 휠은 문서를 내리고 그림은 그대로다
  let b = await partBox(0);
  let y = await scrollY();
  await wheelAt({ x: b.cx, y: b.cy }, 200);
  assert.ok((await scrollY()) > y, `문서가 내려간다: ${y} 에서 ${await scrollY()}`);
  assert.equal(await partView(0), views[0], '누르기 전의 휠은 확대하지 않는다');
  // 2. Ctrl 과 함께면 그 부분만 확대하고 문서는 그대로다
  b = await partBox(0);
  y = await scrollY();
  await wheelAt({ x: b.cx, y: b.cy }, -200, 2);
  assert.notEqual(await partView(0), views[0], 'Ctrl 과 휠');
  assert.equal(await scrollY(), y, 'Ctrl 과 휠은 문서를 내리지 않는다');
  assert.equal(await main('visualViewport.scale'), 1, '브라우저의 쪽 확대도 일어나지 않는다');
  await partButton(0, 'fit');
  assert.equal(await partView(0), views[0]);
  // 3. 부분의 빈 곳을 누르면 그 부분이 휠을 받는다
  b = await partBox(0);
  await clickAt({ x: b.x + 12, y: b.y + b.h - 12 });
  assert.equal((await parts())[0].active, true, '누른 부분');
  y = await scrollY();
  await wheelAt({ x: b.cx, y: b.cy }, -200);
  assert.notEqual(await partView(0), views[0], '누른 뒤의 휠');
  assert.equal(await scrollY(), y, '누른 뒤의 휠은 문서를 내리지 않는다');
  // 4. 마우스가 부분 밖으로 나가면 다시 문서가 휠을 받는다
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.cx, y: b.y - 30, buttons: 0 });
  await sleep(150);
  assert.equal((await parts())[0].active, false, '마우스가 나감');
  const zoomed = await partView(0);
  y = await scrollY();
  await wheelAt({ x: b.cx, y: b.cy }, 200);
  assert.ok((await scrollY()) > y, '나간 뒤 다시 들어와 굴린 휠은 문서를 내린다');
  assert.equal(await partView(0), zoomed);
  // 5. 그림 부분: 누른 뒤의 휠, + 와 맞춤은 img 의 transform 을 바꾼다. 다른 부분은 그대로다
  b = await partBox(1);
  await clickAt({ x: b.x + 12, y: b.y + b.h - 12 });
  assert.deepEqual((await parts()).map((p) => p.active), [false, true, false], '그림 부분을 누르면 다른 부분은 놓는다');
  y = await scrollY();
  await wheelAt({ x: b.cx, y: b.cy }, -200);
  const k1 = scaleOf(await partView(1));
  assert.ok(k1 > scaleOf(views[1]), `그림의 휠 확대: ${views[1]} 에서 ${await partView(1)}`);
  assert.equal(await scrollY(), y);
  await partButton(1, 'zoom-in');
  near(scaleOf(await partView(1)), k1 * 1.25, '그림의 +(브라우저가 transform 을 여섯 자리쯤으로 적는다)', 1e-4);
  await shot('html-10-combined-picture-zoom.png');
  await partButton(1, 'fit');
  assert.equal(await partView(1), views[1], '그림의 맞춤');
  // 6. 작은 지도의 가운데 주제를 눌러 접어도 첫 지도는 그대로다(두 부분의 노드 id 가 같아도 부분 안에서만 찾는다)
  const c = await main(`(() => { const p = document.querySelectorAll('[data-aic-part]')[2]; p.scrollIntoView({ block: 'center' }); const r = p.querySelector('[data-node="${center.id}"] rect').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await clickAt(c);
  const after = await parts();
  assert.equal(after[2].rects, 2, '작은 지도는 가운데만 남는다(배경 네모와 가운데)');
  assert.equal(after[0].rects, first[0].rects, '첫 지도는 그대로');
  assert.equal(await main(`document.querySelectorAll('[data-aic-part]')[0].querySelector('[data-node="${center.id}"]').getAttribute('aria-expanded')`), 'true');
  assert.equal(await partView(0), zoomed, '첫 지도의 보는 곳도 그대로');
  await shot('html-11-combined-fold.png');
  // 7. 요청은 파일과 그림의 data: 주소뿐이고, CSP 가 막은 것도 콘솔 오류도 없다
  const other = requests.filter((u) => u !== combinedUrl && !u.startsWith('data:image/svg+xml;base64,'));
  assert.deepEqual(other, [], `파일 밖의 요청: ${other.join(', ')}`);
  const listen = await send('Page.createIsolatedWorld', { frameId: (await send('Page.getFrameTree')).frameTree.frame.id, worldName: 'listen' });
  const r = await send('Runtime.evaluate', { expression: 'JSON.stringify(window.__violations || null)', contextId: listen.executionContextId, returnByValue: true });
  assert.equal(r.result.value, '[]', 'CSP 위반');
  assert.deepEqual(problems.slice(start), []);
});

for (const r of results) console.log(r);
if (saved.length) console.log(`화면 사진과 파일:\n${saved.join('\n')}`);
// 파일을 연 뒤의 오류는 위 단계가 실패로 적는다. 그 앞(호스트 화면에서 저장할 때)의 오류는 HTML 파일과 따로 적는다.
// 메모리 안의 코어에는 호스트 화면이 부르는 /api/usage-stats 가 없어 404 가 하나 난다(core.check.mjs 에도 같은 오류가 남는다)
const hostProblems = problems.slice(0, problemsBefore);
const fileProblems = problems.slice(problemsBefore);
if (hostProblems.length) console.log(`호스트 화면 단계의 브라우저 오류 ${hostProblems.length}개(HTML 파일과 따로):\n${hostProblems.join('\n')}`);
if (hostProblems.some((p) => !/\/api\/usage-stats\)$/.test(p))) process.exitCode = 1;
if (fileProblems.length) { console.log(`HTML 파일의 브라우저 오류 ${fileProblems.length}개:\n${fileProblems.join('\n')}`); process.exitCode = 1; }
// Windows 에서 kill 만으로는 브라우저가 남아 다음 실행이 같은 포트의 옛 브라우저에 붙는다. 먼저 브라우저에게 끄라고 한다
await Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]);
ws.close();
browser.kill();
await server.close();
await storage.close();
await sleep(300);
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch {}
process.exit(process.exitCode ?? 0);
