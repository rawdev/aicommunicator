// 애니메이션의 HTML 파일(renderOutput 의 html, docs/ko/plugins/animation.md 9절)을 실제 코어로 저장하고, 내려받은 파일을 디스크에서 실제 브라우저로 열어 본다.
// npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-animation/check/html.check.mjs
// 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다. 포트는 AIC_PORT, 기본 4508 과 그 다음).
// 그림은 AI 가 코어의 Engine 으로 만들고, 저장은 호스트 화면의 saveOutput 이 부르는 POST /api/documents/<작업>/outputs 를 사람의 키로 부른다.
// 파일은 GET .../outputs/<id>/file 로 받아 임시 파일로 쓰고 file:// 로 연다. Edge 나 Chrome 이 필요하다(AIC_BROWSER). 화면 사진은 AIC_SHOTS 의 폴더에 남긴다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, PluginRunner } from '../../core/src/index.ts';
import { startCoreServer } from '../../core/src/host/server.ts';
import '../src/load.ts';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.AIC_PORT ?? 4508);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-animation-html-'));
const shots = process.env.AIC_SHOTS ?? null;
if (shots) fs.mkdirSync(shots, { recursive: true });

const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => p && fs.existsSync(p));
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
const doc = (await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: 'Animation html check', plugin: 'aic.animation' })).documentId;
const ai = { documentId: doc, participant: AI_ID, tool: { name: 'check' } };
const latest = () => storage.transaction(doc, async (tx) => (await tx.latestRevision()));
let reqNo = 0;
async function aiApply(steps) {
  const r = await engine.apply(ai, { requestId: `ai-${(reqNo += 1)}`, base: await latest(), steps });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}
// 부품 이름에 </script> 와 따옴표를 넣어 바꿔 적기를 실제 브라우저에서 본다
const NASTY = '</script><script>alert(1)</script> "x" & \'y\' <!-- z';
await aiApply([{ op: 'canvas.start', input: { sample: 'bounce', reason: 'html check' } }]);
const added = await aiApply([{ op: 'part.add', as: '$n', input: { shape: 'rect', x: 4, y: 4, w: 12, h: 6, fill: '#336699', name: NASTY } }]);
const nastyId = added.ids.$n;
const server = await startCoreServer({ engine, auth, plugins, port: PORT, language: 'en' });

// ---- 브라우저 ----
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, 'about:blank'], { stdio: 'ignore' });
let list;
for (let i = 0; i < 150; i += 1) { try { list = await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json(); if (list.find((t) => t.type === 'page')) break; } catch {} await sleep(100); }
const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let seq = 0;
const waits = new Map();
const problems = [];
const requests = [];
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const i = (seq += 1);
  const timer = setTimeout(() => { waits.delete(i); reject(new Error(`${method}: no answer in 10s`)); }, 10000);
  waits.set(i, (m) => { clearTimeout(timer); if (m.error) reject(new Error(`${method}: ${m.error.message}`)); else resolve(m.result); });
  ws.send(JSON.stringify({ id: i, method, params }));
});
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) { waits.get(m.id)?.(m); waits.delete(m.id); return; }
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) problems.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  // CSP 가 막은 것도 여기에 오류로 온다
  if (m.method === 'Log.entryAdded' && (m.params.entry.level === 'error' || m.params.entry.level === 'warning')) problems.push(`${m.params.entry.text}${m.params.entry.url ? ` (${m.params.entry.url})` : ''}`);
  if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request.url);
};
await send('Runtime.enable');
await send('Page.enable');
await send('Log.enable');
await send('Network.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
// 파일의 스크립트가 CSP 에 막히면 securitypolicyviolation 이 난다. 그것을 적어 둘 귀를 보는 쪽(따로 된 world)에만 단다
await send('Page.addScriptToEvaluateOnNewDocument', { source: "window.__violations = []; document.addEventListener('securitypolicyviolation', (e) => window.__violations.push(e.violatedDirective + ' ' + e.blockedURI));", worldName: 'listen' });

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
const violations = async () => {
  const listen = await send('Page.createIsolatedWorld', { frameId: (await send('Page.getFrameTree')).frameTree.frame.id, worldName: 'listen' });
  const r = await send('Runtime.evaluate', { expression: 'JSON.stringify(window.__violations || null)', contextId: listen.executionContextId, returnByValue: true });
  return JSON.parse(r.result.value);
};
const mouse = (type, p) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
async function clickAt(q) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, buttons: 0 }); await mouse('mousePressed', q); await mouse('mouseReleased', q); await sleep(150); }
const svgPoint = () => main(`(() => { const r = document.querySelector('svg').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 4 }; })()`);
const paused = () => main(`document.querySelector('svg').classList.contains('paused')`);
const playStates = () => main(`[...new Set(document.getAnimations().map((a) => a.playState))].sort()`);
// 공이 움직이는 <g>(pt3-move)의 지금 transform
const ballAt = () => main(`getComputedStyle(document.getElementById('pt3-move')).transform`);
const saved = [];
async function shot(name) {
  if (!shots) return;
  const s = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, name), Buffer.from(s.data, 'base64'));
  saved.push(path.join(shots, name));
}

const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push(`통과: ${name}`);
  } catch (e) {
    results.push(`실패: ${name}: ${e.message}`);
    process.exitCode = 1;
  }
  console.log(`  [${results.at(-1).slice(0, 2)}] ${name.slice(0, 40)}`);
}

// ---- 저장과 내려받기 ----
let filePath = null;
let fileText = null;
await step('사람의 키로 POST .../outputs (format html) 하면 코어가 보관하고, GET .../outputs/<id>/file 로 같은 파일을 받는다', async () => {
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs`, { method: 'POST', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ base: await latest(), format: 'html' }) });
  const out = await res.json();
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.fileName, 'bounce.html');
  const file = await fetch(`${server.url}/api/documents/${doc}/outputs/${out.output}/file`, { headers: { authorization: `Bearer ${humanKey}` } });
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'text/html; charset=utf-8');
  fileText = await file.text();
  assert.match(fileText, /^<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-[A-Za-z0-9+/=]+'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">/);
  // 쪽은 SDK 의 htmlPage 가 엮은 움직이는 그림 부분 하나다(코어가 html 디자인의 쪽에 넣는 것과 같은 부분)
  assert.equal([...fileText.matchAll(/<section data-aic-part="aic\.animation"/g)].length, 1);
  filePath = path.join(tmp, 'bounce.html');
  fs.writeFileSync(filePath, fileText);
  if (shots) { fs.writeFileSync(path.join(shots, 'bounce.html'), fileText); saved.push(path.join(shots, 'bounce.html')); }
});

// ---- 디스크의 파일을 연다 ----
const fileUrl = filePath ? pathToFileURL(filePath).href : null;
let problemsBefore = 0;
await step('파일을 file:// 로 열면 CSS 움직임이 돌고, 부품 이름은 바꿔 적힌 속성으로 들며, CSP 가 막은 것과 콘솔 오류가 없다', async () => {
  assert.ok(fileUrl, '받은 파일이 있어야 한다');
  problemsBefore = problems.length;
  requests.length = 0;
  await send('Page.navigate', { url: fileUrl });
  await waitFor(() => main(`document.readyState === 'complete'`), '파일이 열림');
  await sleep(300);
  assert.equal(await main('document.title'), '튀는 공');
  assert.equal(await main('document.scripts.length'), 1);
  assert.equal(await main(`document.getElementById(${JSON.stringify(nastyId)}).getAttribute('data-name')`), NASTY);
  assert.ok((await main('document.getAnimations().length')) > 0, 'CSS 움직임이 있다');
  assert.deepEqual(await playStates(), ['running']);
  const a = await ballAt();
  await sleep(250);
  assert.notEqual(await ballAt(), a, '공이 움직인다');
  assert.equal(await paused(), false);
  assert.deepEqual(await violations(), []);
  assert.deepEqual(problems.slice(problemsBefore), []);
  await shot('anim-html-1-running.png');
});

await step('그림을 누르면 고정 스크립트가 paused 를 붙여 모든 움직임이 멈추고, 다시 누르면 이어진다', async () => {
  await clickAt(await svgPoint());
  assert.equal(await paused(), true, '누르면 paused 가 붙는다');
  await sleep(100);
  assert.deepEqual(await playStates(), ['paused']);
  const a = await ballAt();
  await sleep(300);
  assert.equal(await ballAt(), a, '멈춘 동안 공이 그대로다');
  await shot('anim-html-2-paused.png');
  await clickAt(await svgPoint());
  assert.equal(await paused(), false, '다시 누르면 떨어진다');
  assert.deepEqual(await playStates(), ['running']);
  const b = await ballAt();
  await sleep(250);
  assert.notEqual(await ballAt(), b, '다시 움직인다');
});

await step('파일을 연 뒤 요청은 파일 하나뿐이고, 누른 뒤에도 CSP 가 막은 것과 콘솔 오류가 없다', async () => {
  const other = requests.filter((u) => u !== fileUrl);
  assert.deepEqual(other, [], `파일 밖의 요청: ${other.join(', ')}`);
  results.push(`알림: 파일을 연 뒤 브라우저가 낸 요청 ${requests.length}개: ${requests.join(', ') || '(없음)'}`);
  assert.deepEqual(await violations(), []);
  assert.deepEqual(problems.slice(problemsBefore), []);
});

await step('대조: 고정 스크립트를 한 글자 바꾼 파일은 CSP 가 막아 돌지 않는다(위 확인이 CSP 위반을 잡는다는 것)', async () => {
  const tampered = fileText.replace("() => svg.classList.toggle('paused')", "() =>  svg.classList.toggle('paused')");
  assert.notEqual(tampered, fileText);
  const p = path.join(tmp, 'tampered.html');
  fs.writeFileSync(p, tampered);
  const before = problems.length;
  await send('Page.navigate', { url: pathToFileURL(p).href });
  await waitFor(() => main(`document.readyState === 'complete'`), '바꾼 파일이 열림');
  await sleep(300);
  const v = await violations();
  assert.ok(v.some((x) => /^script-src/.test(x)), `CSP 위반이 적힌다: ${JSON.stringify(v)}`);
  assert.ok(problems.slice(before).some((x) => /Content Security Policy/i.test(x)), '콘솔에도 CSP 오류가 난다');
  problems.length = before;
  await clickAt(await svgPoint());
  assert.equal(await paused(), false, '스크립트가 돌지 않아 눌러도 멈추지 않는다');
  assert.deepEqual(await playStates(), ['running'], 'CSS 움직임은 스크립트 없이도 돈다');
});

for (const r of results) console.log(r);
if (saved.length) console.log(`화면 사진과 파일:\n${saved.join('\n')}`);
if (problems.length) { console.log(`브라우저 오류 ${problems.length}개:\n${problems.join('\n')}`); process.exitCode = 1; }
// Windows 에서 kill 만으로는 브라우저가 남아 다음 실행이 같은 포트의 옛 브라우저에 붙는다. 먼저 브라우저에게 끄라고 한다
await Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]);
ws.close();
browser.kill();
await server.close();
await storage.close();
await sleep(300);
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch {}
process.exit(process.exitCode ?? 0);
