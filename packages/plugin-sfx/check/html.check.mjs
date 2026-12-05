// 효과음의 HTML 파일(renderOutput 의 html, docs/ko/plugins/sfx.md 8절)을 실제 코어로 저장하고, 내려받은 파일을 디스크에서 실제 브라우저로 열어 본다.
// npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-sfx/check/html.check.mjs
// 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다. 포트는 AIC_PORT, 기본 4556 과 그 다음).
// 효과음은 AI 가 코어의 Engine 으로 만들고, 저장은 호스트 화면의 saveOutput 이 부르는 POST /api/documents/<작업>/outputs 를 사람의 키로 부른다.
// 파일은 GET .../outputs/<id>/file 로 받아 임시 파일로 쓰고 file:// 로 연다. Edge 나 Chrome 이 필요하다(AIC_BROWSER). 화면 사진은 AIC_SHOTS 의 폴더에 남긴다.
// 재생을 보려고 파일을 연 뒤 AudioContext, AudioBuffer.copyToChannel, AudioBufferSourceNode.start 를 감싸 부른 것을 적는다(조종 쪽에서 넣으므로 CSP 와 무관하다).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, PluginRunner, Reads } from '../../core/src/index.ts';
import { startCoreServer } from '../../core/src/host/server.ts';
import { sfxQuantize, sfxRender } from '../src/synth.js';
import '../src/load.ts';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.AIC_PORT ?? 4556);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-sfx-html-'));
const shots = process.env.AIC_SHOTS ?? null;
if (shots) fs.mkdirSync(shots, { recursive: true });

const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find((p) => fs.existsSync(p));
if (!browserPath) { console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다'); process.exit(2); }

// ---- 코어와 효과음 ----
const runner = await PluginRunner.create();
const plugin = runner.load(pluginDir);
const plugins = new Map([[plugin.manifest.id, plugin]]);
const storage = await openStorage('sqlite::memory:');
const auth = new Auth(storage);
await auth.ensureDefaults();
const humanKey = await auth.issue(HUMAN_ID);
const engine = new Engine(storage, runner, plugins);
const reads = new Reads(engine);
const doc = (await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: 'Sound effects html check', plugin: 'aic.sfx' })).documentId;
const ai = { documentId: doc, participant: AI_ID, tool: { name: 'check' } };
const latest = () => storage.transaction(doc, async (tx) => (await tx.latestRevision()));
let reqNo = 0;
async function aiApply(steps) {
  const r = await engine.apply(ai, { requestId: `ai-${(reqNo += 1)}`, base: await latest(), steps });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}
// 이름에 </script> 와 따옴표를 넣어 바꿔 적기를 실제 브라우저에서 본다
const NASTY = '</script><script>alert(1)</script> "Boom" & <!-- co';
await aiApply([{ op: 'sample.add', input: { sample: 'retro' } }]);
await aiApply([{ op: 'sound.add', input: { name: NASTY, layers: [{ wave: 'square', length: 0.2, pitch: [[0, 440], [0.2, 880]] }] } }]);
const screenData = async () => (await reads.readConcept(ai, null, null, { forScreen: true })).body;
const server = await startCoreServer({ engine, auth, plugins, port: PORT, language: 'en' });

// ---- 브라우저 ----
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', '--autoplay-policy=no-user-gesture-required', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, 'about:blank'], { stdio: 'ignore' });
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
await send('Emulation.setDeviceMetricsOverride', { width: 900, height: 700, deviceScaleFactor: 1, mobile: false });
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
const playPoint = (i) => main(`(() => { const b = document.querySelector('button[data-i="${i}"]'); b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
// 파일이 쓰는 Web Audio 를 감싸 부른 것을 적는다. 페이지는 누를 때 window.AudioContext 를 읽으므로 연 뒤에 감싸도 된다
const WATCH = `(() => {
  const w = window.__audio = { made: 0, copied: [], started: 0, rates: [] };
  const A = window.AudioContext;
  window.AudioContext = class extends A { constructor(...a) { super(...a); w.made += 1; w.context = this; } };
  const copy = AudioBuffer.prototype.copyToChannel;
  AudioBuffer.prototype.copyToChannel = function (data, ch, ...rest) { w.copied.push(Array.from(data)); w.rates.push(this.sampleRate); return copy.call(this, data, ch, ...rest); };
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...a) { w.started += 1; return start.apply(this, a); };
  return true;
})()`;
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
  assert.equal(out.fileName, 'sound-effects.html');
  const file = await fetch(`${server.url}/api/documents/${doc}/outputs/${out.output}/file`, { headers: { authorization: `Bearer ${humanKey}` } });
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'text/html; charset=utf-8');
  fileText = await file.text();
  assert.match(fileText, /^<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-[A-Za-z0-9+/=]+'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'">/);
  filePath = path.join(tmp, 'sound-effects.html');
  fs.writeFileSync(filePath, fileText);
  if (shots) { fs.writeFileSync(path.join(shots, 'sound-effects.html'), fileText); saved.push(path.join(shots, 'sound-effects.html')); }
});

// ---- 디스크의 파일을 연다 ----
const fileUrl = filePath ? pathToFileURL(filePath).href : null;
let problemsBefore = 0;
await step('파일을 file:// 로 열면 이름이 바꿔 적힌 글자로 보이고, CSP 가 막은 것과 콘솔 오류가 없다', async () => {
  assert.ok(fileUrl, '받은 파일이 있어야 한다');
  problemsBefore = problems.length;
  requests.length = 0;
  await send('Page.navigate', { url: fileUrl });
  await waitFor(() => main(`document.readyState === 'complete'`), '파일이 열림');
  await sleep(300);
  assert.equal(await main('document.title'), 'Sound Effects');
  assert.equal(await main('document.scripts.length'), 2);
  const names = await main(`[...document.querySelectorAll('.name')].map((e) => e.textContent)`);
  assert.deepEqual(names, ['Jump', 'Coin', 'Hit', 'Laser', 'Explosion', NASTY]);
  assert.deepEqual(await violations(), []);
  assert.deepEqual(problems.slice(problemsBefore), []);
  await shot('sfx-html-1-open.png');
});

await step('Play 를 누르면 고정 스크립트가 AudioContext 를 만들고 소리를 시작하며, 넣은 표본이 화면의 sfxQuantize(sfxRender(...)) 와 하나까지 같다', async () => {
  assert.equal(await main(WATCH), true);
  const sounds = (await screenData()).sounds;
  for (const [n, i] of [[1, 4], [2, 5]]) {
    await clickAt(await playPoint(i));
    const w = await waitFor(async () => { const x = await main('({ made: window.__audio.made, started: window.__audio.started, copied: window.__audio.copied.length, rate: window.__audio.rates.at(-1), state: window.__audio.context && window.__audio.context.state })'); return x.started === n ? x : null; }, `${sounds[i].name} 의 재생 시작`);
    assert.deepEqual([w.made, w.started, w.copied, w.rate], [1, n, n, 44100], 'AudioContext 는 하나이고 누를 때마다 소리를 하나 시작한다');
    assert.equal(w.state, 'running');
    const got = await main(`window.__audio.copied[${n - 1}]`);
    const want = Array.from(sfxQuantize(sfxRender(sounds[i], sounds[i].layers)));
    assert.equal(got.length, want.length, '표본 수');
    for (let k = 0; k < want.length; k += 1) if (got[k] !== want[k]) assert.fail(`${sounds[i].name} 표본 ${k}: 파일 ${got[k]}, 화면 ${want[k]}`);
    results.push(`알림: ${JSON.stringify(sounds[i].name)} 을 파일에서 재생, 표본 ${got.length}개가 화면의 계산과 같다`);
  }
  const t0 = await main('window.__audio.context.currentTime');
  await sleep(300);
  assert.ok((await main('window.__audio.context.currentTime')) > t0, 'AudioContext 의 시간이 흐른다');
  await shot('sfx-html-2-played.png');
  try {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await sleep(300);
    await shot('sfx-html-3-dark.png');
    await send('Emulation.setEmulatedMedia', { features: [] });
  } catch { /* 사진만 못 찍는다 */ }
});

await step('파일을 연 뒤 요청은 파일 하나뿐이고, 재생 뒤에도 CSP 가 막은 것과 콘솔 오류가 없다', async () => {
  const other = requests.filter((u) => u !== fileUrl);
  assert.deepEqual(other, [], `파일 밖의 요청: ${other.join(', ')}`);
  results.push(`알림: 파일을 연 뒤 브라우저가 낸 요청 ${requests.length}개: ${requests.join(', ') || '(없음)'}`);
  assert.deepEqual(await violations(), []);
  assert.deepEqual(problems.slice(problemsBefore), []);
});

await step('대조: 고정 스크립트를 한 글자 바꾼 파일은 CSP 가 막아 돌지 않는다(위 확인이 CSP 위반을 잡는다는 것)', async () => {
  const tampered = fileText.replace("'use strict';", "'use strict'; ");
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
  assert.equal(await main(WATCH), true);
  await clickAt(await playPoint(4));
  await sleep(300);
  assert.equal(await main('window.__audio.made'), 0, '스크립트가 돌지 않아 누름이 소리를 내지 않는다');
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
