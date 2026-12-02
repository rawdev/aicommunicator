// "AI 연결" 칸(032 25.1절, 35.2절 7번)을 실제 브라우저로 본다. npm test 에는 넣지 않는다.
//   node tests/browser/start-guide.check.mjs
// aic start(소스)로 코어를 켜서 보낼 한 줄과 접힌 대화창 등록 명령이 있는 모양을 본다. Edge 나 Chrome 이 필요하다. 다른 곳에 있으면
// AIC_BROWSER 에 경로를 적는다. 포트는 AIC_PORT(기본 4395)와 그다음 번호(브라우저 조종)를 쓴다. 화면 사진은 AIC_SHOTS 폴더에 남긴다.
// 2026-11-25 에 대화창마다 다르던 긴 글이 한 줄(START)이 되어, 대화창마다 글을 견주던 것을 등록 명령만 견주는 것으로 바꿨다.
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
      assert.match(await body(), /no notification was sent/);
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
