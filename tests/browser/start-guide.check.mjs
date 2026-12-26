// "AI 연결" 칸(032 25.1절, 35.2절 7번)을 실제 브라우저로 본다. npm test 에는 넣지 않는다.
//   node tests/browser/start-guide.check.mjs
// aic start(소스)로 코어를 켜서 보낼 한 줄과 접힌 대화창 등록 명령이 있는 모양을 본다. Edge 나 Chrome 이 필요하다. 다른 곳에 있으면
// AIC_BROWSER 에 경로를 적는다. 포트는 AIC_PORT(기본 4395)와 그다음 번호(브라우저 조종)를 쓴다. 화면 사진은 AIC_SHOTS 폴더에 남긴다.
// 2026-11-25 에 대화창마다 다르던 긴 글이 한 줄(START)이 되어, 대화창마다 글을 견주던 것을 등록 명령만 견주는 것으로 바꿨다.
// 2026-12-09 에 사람이 닫은 칸이 같은 대화의 상태가 바뀌어도 다시 열리지 않는 것, 문제로 연 칸이 문제가 풀리면 닫히는 것, 말풍선 버튼의 경고색 점을
// 더했다(rawdev "닫기를 눌러도 수시로 나오네"). 진짜 watcher 로 만들기 어려운 상태(연결됨, 멈춤, 불명)는 브라우저 조종(Fetch)으로 코어의 응답을 바꿔 본다.
import '../test-env.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.AIC_PORT ?? 4395);
const DEBUG = PORT + 1;
const U = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 사람이 AI 에게 보낼 한 줄(start-guide.ts 의 START_LINE). 어느 대화창이든 같다
const START = 'Please start working in AIC. Call start_work of the aic MCP server first.';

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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-guide-'));
const data = path.join(tmp, 'data');
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(shots, { recursive: true });
// 화면의 글은 한국어로 본다(이 컴퓨터의 언어와 상관없이). AIC_CHECK_LANG=en 이면 영어 화면을 띄워 눈으로 본다
const core = spawn(process.execPath, ['--import', 'tsx', 'packages/cli/src/aic.ts', 'start', '--port', String(PORT), '--data', data], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, AIC_CODEX_BIN: path.join(tmp, 'missing-codex.exe'), AIC_LANG: process.env.AIC_CHECK_LANG ?? 'ko' } });
let coreOut = '';
core.stdout.on('data', (c) => (coreOut += c));
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, '--window-size=1300,900', 'about:blank'], { stdio: 'ignore' });

let exitCode = 0;
const results = [];
let ws = null;
let id = 0;
const waiting = new Map();
const problems = [];

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const i = ++id;
    waiting.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id: i, method, params }));
  });
}

// 화면이 읽는 GET /api/start-guide 의 응답을 브라우저 조종(Fetch)으로 바꾼다. rewriteGuide 가 null 이면 그대로 넘긴다. 코어에는 시험만을 위한 길을 두지 않는다
let rewriteGuide = null;
async function onGuidePaused(p) {
  let body = '';
  try {
    const r = await send('Fetch.getResponseBody', { requestId: p.requestId });
    body = r.base64Encoded ? Buffer.from(r.body, 'base64').toString('utf8') : r.body;
    if (rewriteGuide && p.responseStatusCode === 200) body = JSON.stringify(rewriteGuide(JSON.parse(body)));
  } catch (e) {
    problems.push(`응답 바꾸기: ${e.message}`);
  }
  const headers = (p.responseHeaders ?? []).filter((x) => !/^content-(length|encoding)$/i.test(x.name));
  // 화면을 다시 여는 사이 끊긴 요청이면 넘기지 못해도 된다
  await send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: p.responseStatusCode ?? 200, responseHeaders: headers, body: Buffer.from(body).toString('base64') }).catch(() => undefined);
}

async function finish() {
  // Windows 에서는 kill 만으로 브라우저가 남아 다음 실행이 같은 포트의 옛 브라우저에 붙는다. 먼저 스스로 끄게 한다
  if (ws) await Promise.race([send('Browser.close').catch(() => undefined), sleep(1500)]);
  browser.kill();
  core.kill();
  setTimeout(() => {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      // 브라우저가 파일을 놓기 전이면 임시 폴더는 남는다
    }
    process.exit(exitCode);
  }, 500);
}

async function waitFor(fn, what, ms = 8000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(80);
  }
  throw new Error(`기다리다 끝남: ${what}${last ? ` (${last.message})` : ''}`);
}

async function hostEval(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function hostClick(selector) {
  await waitFor(() => hostEval(`!!document.querySelector(${JSON.stringify(selector)})`), selector);
  const p = await hostEval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(r.data, 'base64'));
}
async function step(name, fn) {
  try {
    await fn();
    results.push(`통과  ${name}`);
    console.log(`통과  ${name}`);
  } catch (e) {
    exitCode = 1;
    results.push(`실패  ${name}: ${e.message}`);
    console.log(`실패  ${name}: ${e.message}`);
    await shot(`실패-${results.length}`).catch(() => {});
  }
}

/** AI 키로 MCP 세션을 연다(initialize). 코어는 이때 AI 가 연결했다고 적는다. */
async function aiConnects(key) {
  const headers = { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  const init = await fetch(`${U}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'guide-check', version: '1' } } }),
  });
  assert.ok(init.headers.get('mcp-session-id'), 'MCP 세션이 열린다');
  await init.text();
}

try {
  await waitFor(() => fs.existsSync(path.join(data, 'keys.json')) && coreOut.includes('Press Ctrl+C to stop.'), '코어', 60000);
  const keys = JSON.parse(fs.readFileSync(path.join(data, 'keys.json'), 'utf8'));
  const dataArg = data.replace(/\\/g, '/');

  await step('aic start 의 터미널 글에 AI 대화창에서 시작하는 방법과 보낼 한 줄이 있다', async () => {
    assert.match(coreOut, /In the AI chat you registered with aic setup, ask the AI to work with AIC\. The AI opens the screen and starts\. If the AI does not start, send the line below\./);
    assert.ok(coreOut.includes(START), coreOut);
  });

  const list = await waitFor(async () => {
    const t = await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json();
    return t.find((x) => x.type === 'page') ? t : null;
  }, '브라우저', 15000);
  ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => {
    ws.onopen = r;
  });
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    }
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === 'Fetch.requestPaused') onGuidePaused(m.params);
  };
  await send('Runtime.enable');
  await send('Page.enable');
  const WIDE = { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false };
  await send('Emulation.setDeviceMetricsOverride', WIDE);
  const screen = `${U}/#key=${keys.human}`;
  await send('Page.navigate', { url: screen });

  const panelOpen = () => hostEval(`!document.getElementById('guidePanel').hidden`);
  const body = () => hostEval(`document.getElementById('guideBody').textContent`);
  const prompt = () => hostEval(`document.querySelector('[data-guide-prompt]').value`);
  const pick = (client) => hostEval(`(() => { const s = document.querySelector('[data-guide-client]'); s.value = ${JSON.stringify(client)}; s.dispatchEvent(new Event('change')); return true; })()`);
  // 접힌 details 안은 상자가 남아 있어 checkVisibility 로 본다
  const visible = (selector) => hostEval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && el.checkVisibility(); })()`);
  const setupOf = (client) => `setup ${client} --port ${PORT} --data ${dataArg.includes(' ') ? `"${dataArg}"` : dataArg}`;
  const C1 = '00000000-0000-4000-8000-0000000000c1';
  const C2 = '00000000-0000-4000-8000-0000000000c2';
  const C3 = '00000000-0000-4000-8000-0000000000c3';
  const PROBLEM_TITLE = 'Codex 알림 전달을 확인해 주세요';
  // 밝은 화면의 --warn 과 --accent(index.html)
  const WARN = 'rgb(164, 71, 31)';
  const ACCENT = 'rgb(47, 111, 143)';
  const title = () => hostEval(`document.getElementById('guideOpen').title`);
  const dot = () => hostEval(`(() => { const d = document.getElementById('aiDot'); return { shown: !d.hidden, warn: d.classList.contains('warn'), color: getComputedStyle(d).backgroundColor }; })()`);
  /** 코어가 지금 아는 Codex 대화의 상태(사람 키로 읽는다). */
  const watchStatuses = async () => Object.fromEntries((await (await fetch(`${U}/api/start-guide`, { headers: { authorization: `Bearer ${keys.human}` } })).json()).codexWatches.map((w) => [w.thread, w.status]));
  const allFailed = async (threads) => {
    const s = await watchStatuses();
    return threads.every((t) => s[t] === 'failed');
  };
  /**
   * 그 Codex 대화들로 start_work 를 잇달아 부른다. 코어는 실패한 watcher 를 다시 켜고, 그 대화는 연결 확인 중(문제가 아님)이 되었다가 Codex 가
   * 없어 다시 실패한다. rawdev 가 본 "멈춤, 연결 확인 중, 연결됨" 의 오감과 같은 모양이다.
   */
  const codexStart = async (name, threads) => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
    const ai = new Client({ name, version: '1' });
    await ai.connect(new StreamableHTTPClientTransport(new URL(`${U}/mcp`), { requestInit: { headers: { authorization: `Bearer ${keys.ai}` } } }));
    try {
      for (const thread of threads) await ai.callTool({ name: 'start_work', arguments: { client: 'codex', codex_thread: thread } });
    } finally { await ai.close(); }
  };
  /** 화면을 정말로 다시 읽고(같은 문서로 가는 이동이 아니게 Page.reload), 말풍선 버튼의 이름이 expected 가 될 때까지 기다린다. */
  const reload = async (expected) => {
    await hostEval(`(window.__guideCheck = true)`);
    await send('Page.reload');
    await waitFor(() => hostEval(`!window.__guideCheck && document.getElementById('status')?.textContent !== '연결하는 중'`), '다시 읽은 화면');
    await waitFor(async () => (await title()) === expected, `다시 읽은 화면의 버튼 이름 ${expected}`);
  };

  await step('AI 가 연결하기 전에는 "AI 연결" 칸이 저절로 열리고 보낼 한 줄이 있다. 대화창 등록은 접혀 있고 펼치면 aic setup 명령이 있다', async () => {
    await waitFor(panelOpen, 'AI 연결 칸', 15000);
    assert.equal(await hostEval(`document.getElementById('guideTitle').textContent`), 'AI 연결');
    assert.equal(await hostEval(`document.querySelector('[data-guide-state]').dataset.guideState`), 'waiting');
    assert.equal(await hostEval(`document.querySelector('[data-guide-state]').textContent`), 'AI 대화창에서 AIC 로 일하자고 말하면 AI 가 시작합니다. 시작하지 않으면 아래 글을 보냅니다.');
    assert.equal(await hostEval(`document.getElementById('guideOpen').getAttribute('aria-expanded')`), 'true');
    assert.equal(await hostEval(`document.getElementById('guideOpen').title`), 'AI 연결');
    assert.equal(await hostEval(`document.getElementById('aiDot').hidden`), true, 'AI 가 연결하지 않았으면 점이 없다');
    assert.equal(await prompt(), START);
    assert.equal(await hostEval(`document.querySelector('[data-guide-register]').open`), false, '대화창 등록은 접혀 있다');
    assert.equal(await visible('[data-guide-setup]'), false);
    await shot('01-저절로-열림');
    await hostClick('[data-guide-register] summary');
    await waitFor(() => visible('[data-guide-setup]'), '펼친 대화창 등록');
    await pick('claude-code');
    assert.equal(await hostEval(`document.querySelector('[data-guide-register]').open`), true, '대화창을 바꿔도 펼친 채다');
    const setup = await hostEval(`document.querySelector('[data-guide-setup]').value`);
    assert.ok(setup.endsWith(setupOf('claude-code')), setup);
    assert.match(await body(), /대화창에 AIC 를 등록하지 않았으면 대화창을 고르고 아래 명령을 터미널에서 실행합니다/);
    assert.ok(!(await body()).includes(keys.ai) && !(await body()).includes(keys.human), '키는 화면에 없다');
    // 겹쳐 띄우지 않는다: 칸의 아래 끝이 본문 칸의 위 끝보다 위에 있다. 작업이 없으므로 그 아래에 처음 화면이 있다
    assert.ok(await hostEval(`document.getElementById('guidePanel').getBoundingClientRect().bottom <= document.getElementById('main').getBoundingClientRect().top + 1`));
    assert.equal(await visible('#home [data-kind]'), true, '처음 화면');
    await shot('01b-대화창-등록-펼침');
  });

  await step('대화창을 바꾸면 등록 명령이 그 대화창의 것이 되고 보낼 글은 그대로 한 줄이다. [복사] 는 복사하거나 글을 골라 둔다', async () => {
    for (const client of ['codex', 'claude-desktop', 'gemini-cli']) {
      await pick(client);
      assert.ok((await hostEval(`document.querySelector('[data-guide-setup]').value`)).endsWith(setupOf(client)), client);
      assert.equal(await prompt(), START, client);
    }
    await hostClick('[data-guide-copy="AI 에게 보낼 글"]');
    const done = await waitFor(() => hostEval(`document.querySelector('.guide-done').textContent`), '복사 결과');
    assert.match(done, /복사했습니다|Ctrl\+C 로 복사합니다/);
  });

  await step('좁은 창에서 가로로 넘치지 않고, 어두운 화면의 색으로 그려진다', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    const over = await hostEval(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
    assert.ok(over <= 0, `가로로 ${over}px 넘친다`);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await sleep(200);
    assert.equal(await hostEval(`getComputedStyle(document.getElementById('guidePanel')).backgroundColor`), 'rgb(34, 37, 42)');
    await shot('02-좁은-어두운');
    await send('Emulation.setEmulatedMedia', { features: [] });
    await send('Emulation.setDeviceMetricsOverride', WIDE);
  });

  await step('[닫기] 로 닫으면 화면을 다시 열어도 저절로 열리지 않고, 위쪽 버튼으로 다시 연다', async () => {
    await hostClick('#guideClose');
    await waitFor(async () => !(await panelOpen()), '닫기');
    await send('Page.navigate', { url: screen });
    await waitFor(() => hostEval(`document.getElementById('status').textContent !== '연결하는 중'`), '다시 열린 화면');
    await sleep(800);
    assert.equal(await panelOpen(), false, '사람이 닫은 칸은 이 코어가 켜져 있는 동안 저절로 열리지 않는다');
    await hostClick('#guideOpen');
    await waitFor(panelOpen, '버튼으로 다시 열기');
  });

  await step('AI 가 MCP 로 연결하면 열린 칸이 닫히고 말풍선 버튼에 점이 붙는다. 그 뒤에는 저절로 열리지 않으며 버튼으로 열면 연결한 때 한 줄만 나온다', async () => {
    await aiConnects(keys.ai);
    await waitFor(async () => !(await panelOpen()), 'AI 가 연결하면 닫힘');
    assert.equal(await hostEval(`document.getElementById('guideOpen').getAttribute('aria-expanded')`), 'false');
    assert.equal(await hostEval(`document.getElementById('aiDot').hidden`), false, '연결된 표시');
    assert.match(await hostEval(`document.getElementById('guideOpen').title`), /^AI 연결됨: .+/);
    // 사람이 닫은 기록을 지우고 다시 열어도, AI 가 이미 연결했으므로 저절로 열지 않는다
    await hostEval(`sessionStorage.removeItem('aic-guide-closed'), true`);
    await send('Page.navigate', { url: screen });
    await waitFor(() => hostEval(`document.getElementById('status').textContent !== '연결하는 중'`), '다시 열린 화면');
    await sleep(800);
    assert.equal(await panelOpen(), false);
    await hostClick('#guideOpen');
    await waitFor(panelOpen, '버튼으로 열기');
    await waitFor(async () => (await hostEval(`document.querySelector('[data-guide-state]')?.dataset.guideState`)) === 'connected', '연결한 때');
    assert.match(await body(), /^AI 가 .+ 에 연결했습니다\.$/);
    assert.equal(await hostEval(`!!document.querySelector('[data-guide-prompt]')`), false, '연결한 뒤에는 보낼 글을 보이지 않는다');
    await shot('03-연결한-뒤');
  });

  await step('Codex 연결 실패는 MCP 연결 성공과 구분해 화면에 보이고, 전달 성공으로 표시하지 않는다', async () => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
    const ai = new Client({ name: 'codex-watch-screen-check', version: '1' });
    await ai.connect(new StreamableHTTPClientTransport(new URL(`${U}/mcp`), { requestInit: { headers: { authorization: `Bearer ${keys.ai}` } } }));
    try {
      const result = await ai.callTool({ name: 'start_work', arguments: { client: 'codex', codex_thread: '00000000-0000-4000-8000-0000000000c1' } });
      assert.equal(JSON.parse(result.content[0].text).wake.ready, false);
      await waitFor(async () => (await body()).includes('Codex 알림 연결 실패'), '연결 실패 안내', 15000);
      assert.equal(await panelOpen(), true, 'MCP가 연결돼 있어도 전달 실패를 자동으로 알린다');
      assert.match(await body(), /대화창에서 AI 에게 화면의 선택을 읽어 달라고/);
      await hostEval(`document.querySelector('[data-codex-watch] details').open = true`);
      assert.match(await body(), /no notification was (?:sent|queued)/);
      await hostEval(`document.querySelector('[data-codex-watch] details').open = false`);
      assert.equal(await hostEval(`document.getElementById('aiDot').hidden`), false, 'MCP 연결 표시는 유지하고 Codex 전달 실패만 따로 보인다');
      await shot('04-Codex-알림-연결-실패');
    } finally { await ai.close(); }
  });

  await step('사람이 닫은 Codex 전달 문제로는 화면을 다시 열어도 칸이 저절로 열리지 않고, 다른 대화에 새 문제가 생기면 다시 연다', async () => {
    await hostClick('#guideClose');
    await waitFor(async () => !(await panelOpen()), '닫기');
    await send('Page.navigate', { url: screen });
    await waitFor(() => hostEval(`document.getElementById('status').textContent !== '연결하는 중'`), '다시 열린 화면');
    await sleep(1500);
    assert.equal(await panelOpen(), false, '이미 닫아 본 문제로는 다시 열지 않는다');
    assert.equal(await hostEval(`document.getElementById('guideOpen').title`), 'Codex 알림 전달을 확인해 주세요', '닫아도 버튼 이름으로 문제를 알린다');
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
    const ai = new Client({ name: 'codex-watch-screen-check-2', version: '1' });
    await ai.connect(new StreamableHTTPClientTransport(new URL(`${U}/mcp`), { requestInit: { headers: { authorization: `Bearer ${keys.ai}` } } }));
    try {
      await ai.callTool({ name: 'start_work', arguments: { client: 'codex', codex_thread: '00000000-0000-4000-8000-0000000000c2' } });
      await waitFor(panelOpen, '새 문제로 다시 열림', 15000);
      await waitFor(async () => (await hostEval(`document.querySelectorAll('[data-codex-watch="failed"]').length`)) === 2, '두 대화의 실패', 15000);
    } finally { await ai.close(); }
  });

  await step('Codex 전달 문제로 저절로 열린 칸은 문제가 모두 풀리면 저절로 닫히고, 사람이 닫지 않은 대화가 다시 실패하면 다시 연다', async () => {
    await waitFor(() => allFailed([C1, C2]), '두 대화의 실패', 20000);
    assert.equal(await panelOpen(), true, '앞 단계에서 c2 의 새 문제로 열린 채다');
    // 두 대화의 watcher 를 다시 켠다. 둘 다 연결 확인 중인 동안에는 문제가 없다
    await codexStart('codex-watch-screen-check-3', [C1, C2]);
    await waitFor(async () => !(await panelOpen()), '문제가 모두 풀리면 닫힘', 15000);
    await shot('05-문제가-풀려-닫힘');
    // 다시 실패한다. c1 은 사람이 닫을 때 목록에 있었고, c2 는 사람이 닫지 않았으므로 칸이 한 번 열린다
    await waitFor(() => allFailed([C1, C2]), '두 대화의 다시 실패', 20000);
    await waitFor(panelOpen, '사람이 닫지 않은 c2 의 문제로 다시 열림', 15000);
  });

  await step('사람이 닫으면 그때 목록에 있던 대화는 문제가 풀렸다가 다시 실패해도 칸을 열지 않고, 말풍선 버튼의 점이 경고색으로 문제를 알린다(rawdev 2026-12-09)', async () => {
    await hostClick('#guideClose');
    await waitFor(async () => !(await panelOpen()), '닫기');
    assert.equal(await title(), PROBLEM_TITLE);
    assert.deepEqual(await dot(), { shown: true, warn: true, color: WARN }, '닫아도 점이 경고색으로 문제를 알린다');
    await codexStart('codex-watch-screen-check-4', [C1, C2]);
    // 화면이 문제가 풀린 상태를 읽었다(버튼 이름과 점이 돌아온다). 곧 다시 실패하므로 이름과 점을 한 번에 읽는다
    const cleared = await waitFor(async () => {
      const s = await hostEval(`(() => { const d = document.getElementById('aiDot'); return { title: document.getElementById('guideOpen').title, dot: { shown: !d.hidden, warn: d.classList.contains('warn'), color: getComputedStyle(d).backgroundColor } }; })()`);
      return /^AI 연결됨: .+/.test(s.title) ? s : null;
    }, '문제가 풀린 동안의 버튼 이름', 15000);
    assert.deepEqual(cleared.dot, { shown: true, warn: false, color: ACCENT }, '문제가 없으면 강조색 점');
    assert.equal(await panelOpen(), false);
    await waitFor(() => allFailed([C1, C2]), '두 대화의 다시 실패', 20000);
    await waitFor(async () => (await title()) === PROBLEM_TITLE, '다시 실패한 뒤의 버튼 이름', 15000);
    await sleep(1000);
    assert.equal(await panelOpen(), false, '사람이 닫은 대화가 풀렸다가 다시 실패해도 열지 않는다');
    assert.deepEqual(await dot(), { shown: true, warn: true, color: WARN });
    await reload(PROBLEM_TITLE);
    await sleep(1000);
    assert.equal(await panelOpen(), false, '화면을 다시 읽어도 열지 않는다');
    assert.deepEqual(await dot(), { shown: true, warn: true, color: WARN });
    await shot('06-닫은-뒤-경고색-점');
  });

  await step('코어의 응답을 바꿔 본다: 닫을 때 연결돼 있던 대화가 나중에 멈추거나 닫은 대화의 상태만 바뀌어도 열지 않는다. AI 가 연결하지 않았어도 문제가 있으면 점이 경고색이다. 사람이 버튼으로 연 칸은 문제가 풀려도 그대로다', async () => {
    const w = (thread, status) => ({ thread, status, note: 'rewritten by start-guide.check' });
    const refresh = () => hostEval(`refreshGuide().then(() => true)`); // ai 알림이 오면 화면이 하는 일
    rewriteGuide = (v) => ({ ...v, codexWatches: [w(C1, 'failed'), w(C2, 'failed'), w(C3, 'ready')] });
    await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/start-guide*', requestStage: 'Response' }] });
    try {
      await reload(PROBLEM_TITLE);
      // 사람이 버튼으로 열어 c3 가 연결된 것을 보고 닫는다. 닫을 때 목록에 있던 c1, c2, c3 가 모두 닫은 기록에 들어간다. 앞 단계가 실패해 칸이
      // 열려 있어도 이 단계는 따로 본다
      if (!(await panelOpen())) await hostClick('#guideOpen');
      await waitFor(async () => (await hostEval(`document.querySelectorAll('[data-codex-watch]').length`)) === 3, '세 대화');
      assert.equal(await hostEval(`document.querySelectorAll('[data-codex-watch="ready"]').length`), 1);
      await hostClick('#guideClose');
      await waitFor(async () => !(await panelOpen()), '닫기');
      // 같은 대화의 상태만 바뀐다(c1 은 실패에서 멈춤, c2 는 실패에서 불명). 연결돼 있던 c3 는 멈춘다
      rewriteGuide = (v) => ({ ...v, codexWatches: [w(C1, 'stopped'), w(C2, 'uncertain'), w(C3, 'stopped')] });
      await refresh();
      assert.equal(await panelOpen(), false, '상태만 바뀐 문제와 닫을 때 연결돼 있던 대화의 멈춤');
      await reload(PROBLEM_TITLE);
      await sleep(800);
      assert.equal(await panelOpen(), false, '화면을 다시 읽어도 열지 않는다');
      // AI 가 아직 연결하지 않았어도 문제가 있으면 점이 경고색으로 보이고, 문제가 없으면 점이 없다
      rewriteGuide = (v) => ({ ...v, aiConnectedAt: null, codexWatches: [w(C1, 'failed')] });
      await refresh();
      assert.equal(await title(), PROBLEM_TITLE);
      assert.deepEqual(await dot(), { shown: true, warn: true, color: WARN }, 'AI 가 연결하지 않았어도 문제를 알린다');
      rewriteGuide = (v) => ({ ...v, aiConnectedAt: null, codexWatches: [w(C1, 'connecting')] });
      await refresh();
      assert.equal((await dot()).shown, false, 'AI 가 연결하지 않았고 문제도 없으면 점이 없다');
      assert.equal(await panelOpen(), false, '사람이 닫았으므로 AI 연결 안내로도 열지 않는다');
      // 사람이 버튼으로 연 칸은 문제가 모두 풀려도 닫지 않는다
      rewriteGuide = (v) => ({ ...v, codexWatches: [w(C1, 'failed'), w(C2, 'failed'), w(C3, 'stopped')] });
      await refresh();
      await hostClick('#guideOpen');
      await waitFor(panelOpen, '버튼으로 열기');
      rewriteGuide = (v) => ({ ...v, codexWatches: [w(C1, 'ready'), w(C2, 'ready'), w(C3, 'ready')] });
      await refresh();
      await sleep(300);
      assert.equal(await panelOpen(), true, '사람이 버튼으로 연 칸은 그대로다');
      assert.deepEqual(await dot(), { shown: true, warn: false, color: ACCENT });
      await shot('07-버튼으로-연-칸');
      await hostClick('#guideClose');
    } finally {
      rewriteGuide = null;
      await send('Fetch.disable');
    }
  });

  await step('문제가 있는 알림은 어느 대화창인지 알린다: 앱에서 보이는 제목, 쓰는 작업, 토론의 역할. 문제가 있는 대화가 앞이고, 이름을 모르면 그렇게 적으며, 좁은 창에서 넘치지 않는다', async () => {
    const chat = (o = {}) => ({ title: null, app: 'Codex', name: null, number: null, work: null, discussion: null, lastAt: null, ...o });
    const w = (thread, status, c) => ({ thread, status, note: 'rewritten by start-guide.check', ...(c ? { chat: c } : {}) });
    const work = { id: 'doc-9', title: '봄 메뉴판' };
    rewriteGuide = (v) => ({ ...v, codexWatches: [
      w(C1, 'ready', chat({ title: '사진 고르기' })),
      w(C2, 'uncertain', chat({ title: '<b>가격</b> 다듬기', name: 'sol', work, discussion: { leads: false, role: 'sol' }, lastAt: '2026-12-26T02:00:00Z' })),
      w(C3, 'uncertain', chat({ name: '문서 정리', work })),
      w('00000000-0000-4000-8000-0000000000d4', 'stopped', chat()),
      w('00000000-0000-4000-8000-0000000000d5', 'stopped'),
    ] });
    await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/start-guide*', requestStage: 'Response' }] });
    try {
      await hostEval(`refreshGuide().then(() => true)`);
      if (!(await panelOpen())) await hostClick('#guideOpen');
      await waitFor(async () => (await hostEval(`document.querySelectorAll('[data-codex-watch]').length`)) === 5, '다섯 대화');
      const rows = await hostEval(`[...document.querySelectorAll('[data-codex-watch]')].map((s) => [s.dataset.codexWatch, s.querySelector('[data-watch-chat]')?.textContent ?? null, s.querySelector('[data-watch-facts]')?.textContent ?? null])`);
      assert.deepEqual(rows.map((r) => r[0]), ['uncertain', 'uncertain', 'stopped', 'stopped', 'ready']);
      assert.equal(rows[0][1], '대화창: "<b>가격</b> 다듬기"');
      assert.match(rows[0][2], /^AIC 에서 부르는 이름: sol, 이 대화가 쓰는 작업: 봄 메뉴판, 토론에서 맡은 역할: sol, 마지막으로 AIC 를 쓴 때: /);
      assert.deepEqual(rows[1].slice(1), ['대화창: 문서 정리(Codex)', '이 대화가 쓰는 작업: 봄 메뉴판']);
      assert.deepEqual(rows[2].slice(1), ['대화창의 이름을 알 수 없습니다. Codex 에서 AIC 를 쓰던 대화를 찾아 주세요.', null]);
      assert.deepEqual(rows[3].slice(1), [null, null], '옛 코어는 chat 을 주지 않는다');
      assert.equal(rows[4][1], '대화창: "사진 고르기"');
      assert.equal(await title(), 'Codex 알림 전달을 확인해 주세요. 대화창: "<b>가격</b> 다듬기", 문서 정리(Codex)');
      await shot('08-어느-대화창인지');
      await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 1, mobile: false });
      await sleep(300);
      assert.ok(await hostEval(`(() => { const p = document.getElementById('guidePanel'); return p.scrollWidth <= p.clientWidth; })()`), '좁은 창에서 넘치지 않는다');
      await shot('08-어느-대화창인지-좁은-창');
      await send('Emulation.clearDeviceMetricsOverride');
      await hostClick('#guideClose');
    } finally {
      rewriteGuide = null;
      await send('Fetch.disable');
    }
  });

  await step('화면에 스크립트 오류가 없다', async () => {
    assert.deepEqual(problems, []);
  });
} catch (e) {
  exitCode = 1;
  console.log(`중단: ${e.stack ?? e.message}`);
} finally {
  console.log(`\n${results.filter((r) => r.startsWith('통과')).length} 통과, ${results.filter((r) => r.startsWith('실패')).length} 실패. 화면 사진: ${shots}`);
  await finish();
}
