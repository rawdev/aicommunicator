// AIC 가 새로 바뀐 뒤 옛 화면이 열려 있는 탭의 한 줄(host-screen.md 2절)을 실제 코어와 브라우저로 본다. npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/screen-news.check.mjs
// 임시 데이터 폴더의 코어를 끄고, 화면 파일이 다른 코어를 같은 포트에 켠다. Edge 나 Chrome 이 필요하다. 다른 곳에 있으면 AIC_BROWSER 에 경로를 적는다.
import '../test-env.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startCore } from '../../packages/core/src/start.ts';

process.env.AIC_NO_BROWSER = '1';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BROWSERS = [
  process.env.AIC_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const browserPath = BROWSERS.find((p) => fs.existsSync(p));
if (!browserPath) {
  console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다');
  process.exit(2);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-screen-news-check-'));
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(shots, { recursive: true });
const ui = path.join(root, 'packages/host-ui/src');
const newer = path.join(tmp, 'ui');
fs.cpSync(ui, newer, { recursive: true });
fs.appendFileSync(path.join(newer, 'host.js'), '\nwindow.__newer = true;\n');
const boot = (port, hostUiDir) => startCore({ port, hostUiDir, data: path.join(tmp, 'data'), language: 'ko', pluginDirs: [path.join(root, 'packages')], openScreen: () => true, log: () => {}, error: () => {} });
let core = await boot(0, ui);
const port = Number(new URL(core.url).port);
const again = async (dir) => {
  await core.close();
  core = await boot(port, dir);
};
const profile = path.join(tmp, 'profile');
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-features=BackForwardCache', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--window-size=1300,900', 'about:blank'], { stdio: 'ignore' });

let exitCode = 0;
let passed = 0;
let ws = null;
let id = 0;
const waiting = new Map();
const problems = [];

function send(method, params = {}, sessionId = undefined) {
  return new Promise((resolve, reject) => {
    const i = ++id;
    waiting.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}
async function waitFor(fn, what, ms = 10000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(60);
  }
  throw new Error(`기다리다 끝남: ${what}${last ? ` (${last.message})` : ''}`);
}
async function hostEval(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function click(selector) {
  await waitFor(() => hostEval(`document.querySelector(${JSON.stringify(selector)})?.getClientRects().length > 0`), selector);
  await hostEval(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'nearest' })`);
  const p = await hostEval(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
}
const text = (selector) => hostEval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e && e.getClientRects().length ? e.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`);
const fits = () => hostEval(`document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#screenNews *')].every((e) => e.getBoundingClientRect().right <= innerWidth + 1)`);
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `screen-news-${name}.png`), Buffer.from(r.data, 'base64'));
}
const sockets = new Set();
let joined = 0;
const WIDE = { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false };
const NARROW = { width: 375, height: 812, deviceScaleFactor: 2, mobile: true };
const size = (s) => send('Emulation.setDeviceMetricsOverride', s);
const scheme = (value) => send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
async function step(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`통과  ${name}`);
  } catch (e) {
    exitCode = 1;
    console.log(`실패  ${name}: ${e.message}`);
    await shot(`실패-${name.slice(0, 5)}`).catch(() => {});
  }
}

const LINE = 'AIC 가 새로 바뀌었습니다. 새로고침하면 새 화면이 나옵니다 새로고침';

try {
  const debug = await waitFor(() => fs.existsSync(path.join(profile, 'DevToolsActivePort')) && fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0], '브라우저', 15000);
  const tab = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${debug}/json`)).json()).find((x) => x.type === 'page'), '탭');
  ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    }
    // 코어가 알림 연결에 처음 답한 글(status)을 받은 횟수
    if (m.method === 'Network.webSocketCreated' && m.params.url.endsWith('/api/events/socket')) sockets.add(m.params.requestId);
    if (m.method === 'Network.webSocketFrameReceived' && sockets.has(m.params.requestId) && m.params.response.payloadData.startsWith('{"status":200')) joined += 1;
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  };
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Page.enable');
  await size(WIDE);
  await scheme('light');
  const remote = await (await fetch(`${core.url}/api/participants`, { method: 'POST', headers: { authorization: `Bearer ${core.keys.human}`, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'human', name: 'Pia' }) })).json();
  const open = async (key) => {
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${core.url}/#key=${key}` });
    await waitFor(() => hostEval(`document.getElementById('home')?.getClientRects().length > 0`), '처음 화면', 20000);
    await sleep(500);
  };
  /** 화면이 새로 켠 코어에 알림 연결을 다시 이을 때까지 기다린다. before 는 다시 켜기 전의 횟수다. */
  const listening = (before) => waitFor(() => joined > before, '다시 이음', 20000);

  await step('같은 화면의 AIC 를 다시 켜면 아무 말도 하지 않는다', async () => {
    await open(core.keys.human);
    const before = joined;
    assert.ok(before > 0, '처음에 이은 알림 연결');
    await again(ui);
    await listening(before);
    await sleep(4000);
    assert.equal(await text('#screenNews'), '');
  });

  await step('화면이 바뀐 AIC 를 켜면 한 줄이 나오고, 적던 글은 [새로고침] 을 누를 때까지 그대로다', async () => {
    await hostEval(`(() => { const i = document.createElement('input'); i.id = 'typed'; i.value = '적던 글'; document.body.append(i); })()`);
    await again(newer);
    await waitFor(async () => (await text('#screenNews')) === LINE, '한 줄', 20000);
    await sleep(500);
    assert.deepEqual(await hostEval(`[document.getElementById('typed').value, window.__newer ?? null]`), ['적던 글', null]);
    await shot('01-밝은-화면');
    await scheme('dark');
    await size(NARROW);
    await sleep(200);
    assert.equal(await fits(), true, '좁은 창에서 옆으로 넘치지 않는다');
    await shot('02-어두운-좁은-창');
    await size(WIDE);
    await scheme('light');
    await click('[data-screen-news="reload"]');
    await waitFor(() => hostEval('window.__newer === true'), '새 화면', 20000);
    await sleep(500);
    assert.equal(await text('#screenNews'), '');
  });

  await step('원격 사람의 화면에도 나온다', async () => {
    await open(remote.key);
    assert.equal(await text('#screenNews'), '');
    await again(ui);
    await waitFor(async () => (await text('#screenNews')) === LINE, '한 줄', 20000);
  });

  await step('화면에 스크립트 오류가 없다', async () => assert.deepEqual(problems, []));
} catch (e) {
  exitCode = 1;
  console.log(`중단: ${e.stack ?? e.message}`);
} finally {
  console.log(`\n${passed} 통과. 화면 사진: ${shots}`);
  // Windows 에서는 kill 만으로 브라우저가 남는다. 먼저 스스로 끄게 한다
  if (ws) await Promise.race([send('Browser.close').catch(() => undefined), sleep(1500)]);
  browser.kill();
  await core.close().catch(() => undefined);
  await sleep(500);
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    // 브라우저가 파일을 놓기 전이면 임시 폴더는 남는다
  }
  process.exit(exitCode);
}
