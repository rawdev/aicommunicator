// 오른쪽 칸(메모함, 결과물, 보기)의 너비 조절(host-screen.md 3절 5번, rawdev 2026-12-02 "오른쪽 메모나 보기창은 조절이 안돼. 되게 해줘")을
// 실제 브라우저로 본다. npm test 에는 넣지 않는다.
//   node tests/browser/side-resize.check.mjs
// 빈 데이터 폴더로 코어(소스)를 켜고 aic.story 작업에 화면 둘을 둔 뒤, 칸이 보일 때만 손잡이가 있는지, 끌어 바꾼 너비가 다시 열어도
// 남는지, 메모함 탭의 너비와 결과물과 보기 탭의 너비가 따로인지, 두 번 누르면 처음 너비로 돌아가는지, 화살표, 240px 과 창 너비 60% 의
// 한도, 창이 좁아지면 보이는 너비만 줄어드는지, 좁은 창(390px)에서 칸이 접힌 채 시작하고 열면 플러그인 화면 위에 겹치며 손잡이가
// 없는지, 왼쪽 목록과 함께 가장 넓게 끌어도 주 화면이 320px 은
// 남는지 본다. Edge 나 Chrome 이 필요하다. 포트는
// AIC_PORT(기본 4475)와 그다음 번호(브라우저 조종)를 쓴다. 화면 사진은 AIC_SHOTS 폴더(없으면 임시 폴더 아래 aic-side-resize-shots-*)에
// 남긴다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.AIC_PORT ?? 4475);
const DEBUG = PORT + 1;
const U = `http://127.0.0.1:${PORT}`;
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-side-resize-'));
const data = path.join(tmp, 'data');
// 화면 사진은 끝난 뒤에도 남긴다(임시 데이터 폴더는 지운다)
const shots = process.env.AIC_SHOTS ?? fs.mkdtempSync(path.join(os.tmpdir(), 'aic-side-resize-shots-'));
fs.mkdirSync(shots, { recursive: true });
// 화면의 글은 한국어로 본다(이 컴퓨터의 언어와 상관없이)
const core = spawn(process.execPath, ['--import', 'tsx', 'packages/core/src/main.ts', '--port', String(PORT), '--data', data], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, AIC_NO_BROWSER: '1', AIC_LANG: process.env.AIC_CHECK_LANG ?? 'ko' } });
core.stdout.resume();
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
    await sleep(80);
  }
  throw new Error(`기다리다 끝남: ${what}${last ? ` (${last.message})` : ''}`);
}

async function hostEval(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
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

try {
  await waitFor(() => fs.existsSync(path.join(data, 'keys.json')) && fs.existsSync(path.join(data, 'mcp.json')), '코어', 60000);
  await waitFor(async () => (await fetch(`${U}/`)).ok, '코어 응답', 15000);
  const keys = JSON.parse(fs.readFileSync(path.join(data, 'keys.json'), 'utf8'));
  const api = async (p, body) => {
    const res = await fetch(`${U}${p}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${keys.human}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return res.json();
  };
  let mcpSession = null;
  let mcpId = 0;
  /** AI 키로 MCP 도구를 부른다. 처음 부를 때 세션을 연다. */
  const mcp = async (tool, args) => {
    const headers = { authorization: `Bearer ${keys.ai}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (!mcpSession) {
      const init = await fetch(`${U}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpId, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'side-resize-check', version: '1' } } }) });
      mcpSession = init.headers.get('mcp-session-id');
      await init.text();
      await (await fetch(`${U}/mcp`, { method: 'POST', headers: { ...headers, 'mcp-session-id': mcpSession }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) })).text();
    }
    const r = await fetch(`${U}/mcp`, { method: 'POST', headers: { ...headers, 'mcp-session-id': mcpSession }, body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpId, method: 'tools/call', params: { name: tool, arguments: args } }) });
    const j = await r.json();
    if (j.error) throw new Error(JSON.stringify(j.error));
    const text = j.result.content[0].text;
    return text.startsWith('{') ? JSON.parse(text) : text;
  };

  // 작업 하나를 만들고(AI 가 열고 사람이 고른 것처럼) 화면을 하나 더한다. 둘째 화면은 [보기] 로 보기 탭을 여는 데 쓴다
  const opened = await mcp('create_document', { title: '오른쪽 칸 너비 확인', plugin: 'aic.story' });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const chosen = await api(`/api/starts/${encodeURIComponent(opened.start)}/choose`, { title: opened.title });
  assert.equal(chosen.ok, true, JSON.stringify(chosen));
  const doc = chosen.start.document;
  const added = await mcp('add_instance', { document: doc, request_id: 'ai-add-1', base_revision: chosen.start.revision, package: 'aic.story', title: '둘째 화면' });
  assert.equal(added.ok, true, JSON.stringify(added));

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
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  };
  await send('Runtime.enable');
  await send('Page.enable');
  // 넓은 창(1300px)이라 한도는 240px 과 740px 이다. 창 너비의 60% 는 780px 이지만 왼쪽 목록(처음 240px) 옆에 주 화면 320px 을 남기면
  // 1300 - 240 - 320 = 740px 이다. 넓힌 탭의 처음 너비는 520px(40vw)이다
  const WIDE = { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false };
  await send('Emulation.setDeviceMetricsOverride', WIDE);
  const opening = async () => {
    await waitFor(() => hostEval(`document.getElementById('status').textContent !== '연결하는 중'`), '화면', 15000);
    await waitFor(() => hostEval(`document.getElementById('workTitle').textContent === '오른쪽 칸 너비 확인'`), '작업이 열림', 15000);
    await waitFor(() => hostEval(`!document.getElementById('side').hidden && document.querySelectorAll('#switchMenu button[data-instance]').length === 2`), '오른쪽 칸과 두 화면', 15000);
  };
  await send('Page.navigate', { url: `${U}/#key=${keys.human}` });
  await opening();

  const sideW = () => hostEval(`Math.round(document.getElementById('side').getBoundingClientRect().width)`);
  const gripAt = (grip = 'sideGrip') => hostEval(`(() => { const r = document.getElementById(${JSON.stringify(grip)}).getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2), r.width, r.height]; })()`);
  const gripShown = async () => {
    const [, , w, h] = await gripAt();
    return w > 0 && h > 0;
  };
  const valueNow = () => hostEval(`Number(document.getElementById('sideGrip').getAttribute('aria-valuenow'))`);
  /** 기억한 두 너비. [메모함 탭, 결과물과 보기 탭] */
  const stored = () => hostEval(`[localStorage.getItem('aic.sidePanel.width'), localStorage.getItem('aic.sidePanel.wideWidth')]`);
  const tab = (name) => hostEval(`document.getElementById(${JSON.stringify(name)}).click(), true`);
  const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra });
  /** 손잡이(빼면 오른쪽 칸의 것)를 dx 만큼 끈다. 끄는 중간에 플러그인 화면이 포인터를 가져가지 않는지 함께 돌려준다. */
  const drag = async (dx, grip = 'sideGrip') => {
    const [x, y] = await gripAt(grip);
    await mouse('mousePressed', x, y);
    await mouse('mouseMoved', x + Math.round(dx / 2), y);
    // 커서가 플러그인 화면(iframe) 위를 지나도 끌기가 이어진다
    await mouse('mouseMoved', x + dx, y);
    const during = await hostEval(`[document.body.classList.contains('panel-resizing'), getComputedStyle(document.getElementById('view')).pointerEvents]`);
    await mouse('mouseReleased', x + dx, y);
    return during;
  };
  const key = async (k, code, vk) => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
  };

  await step('오른쪽 칸이 숨어 있으면 손잡이가 없고, 메모함 버튼으로 열면 칸의 왼쪽 끝에 손잡이가 있다', async () => {
    assert.equal(await hostEval(`sideClosed()`), true, '처음에는 숨어 있다');
    assert.equal(await gripShown(), false, '숨은 칸의 손잡이');
    await hostEval(`document.getElementById('sideMemo').click(), true`);
    await waitFor(async () => !(await hostEval(`sideClosed()`)), '칸이 열림');
    assert.equal(await gripShown(), true, '연 칸의 손잡이');
    assert.deepEqual(
      await hostEval(`(() => { const g = document.getElementById('sideGrip'); return [g.getAttribute('role'), g.getAttribute('aria-orientation'), g.getAttribute('aria-controls'), g.tabIndex, g.getAttribute('aria-label'), g.getAttribute('title'), getComputedStyle(g).cursor, g.getAttribute('aria-valuemin'), g.getAttribute('aria-valuemax'), g.getAttribute('aria-valuenow')]; })()`),
      ['separator', 'vertical', 'side', 0, '오른쪽 칸 너비 조절', '오른쪽 칸 너비 조절', 'col-resize', '240', '740', '300'],
    );
    // 손잡이는 칸의 왼쪽 경계선 위에 있다
    const [gx] = await gripAt();
    const left = await hostEval(`Math.round(document.getElementById('side').getBoundingClientRect().left)`);
    assert.ok(Math.abs(gx - left) <= 1, `손잡이 ${gx}, 칸의 왼쪽 ${left}`);
    assert.equal(await sideW(), 300, '메모함 탭의 처음 너비');
    await shot('01-메모함-손잡이');
  });

  await step('손잡이를 왼쪽으로 끌면 칸이 넓어지고 240px 과 한도(창 너비의 60%, 주 화면 320px) 사이에서 바뀐다. 끄는 동안 플러그인 화면은 포인터를 가져가지 않는다', async () => {
    const during = await drag(-100);
    assert.deepEqual(during, [true, 'none'], '끄는 동안');
    assert.equal(await sideW(), 400);
    assert.equal(await hostEval(`document.body.classList.contains('panel-resizing')`), false, '놓으면 끝난다');
    assert.equal(await hostEval(`getComputedStyle(document.getElementById('view')).pointerEvents`), 'auto', '놓으면 플러그인 화면이 다시 포인터를 받는다');
    assert.deepEqual(await stored(), ['400', null]);
    await drag(-1000);
    assert.equal(await sideW(), 740, '가장 넓게');
    await drag(1000);
    assert.equal(await sideW(), 240, '가장 좁게');
    await drag(-120);
    assert.equal(await sideW(), 360);
    assert.equal(await valueNow(), 360);
    assert.deepEqual(await stored(), ['360', null], '메모함 탭의 너비만 기억한다');
    await shot('02-메모함-너비-조절');
  });

  await step('결과물 탭은 따로 기억한 넓힌 너비(처음 40vw)를 쓰고, 끌어 바꿔도 메모함 탭의 너비는 그대로다', async () => {
    await tab('tabArtifact');
    await waitFor(() => hostEval(`document.getElementById('side').classList.contains('wide')`), '넓힌 칸');
    assert.equal(await sideW(), 520, '넓힌 탭의 처음 너비');
    assert.equal(await valueNow(), 520);
    await drag(-60);
    assert.equal(await sideW(), 580);
    assert.deepEqual(await stored(), ['360', '580']);
    await tab('tabMemo');
    assert.equal(await sideW(), 360, '메모함 탭으로 돌아오면 메모함 탭의 너비');
    assert.equal(await valueNow(), 360);
    await tab('tabArtifact');
    assert.equal(await sideW(), 580);
    await shot('03-결과물-너비-조절');
  });

  await step('고른 너비는 다시 열어도 남고, 보기 탭은 결과물 탭과 같은 넓힌 너비를 쓴다', async () => {
    // 옛 화면에서 기다림이 끝나지 않도록 표시를 남기고, 그 표시가 없는 새 화면을 기다린다
    await hostEval(`window.__beforeReload = true`);
    await send('Page.reload');
    await waitFor(() => hostEval(`!window.__beforeReload`), '다시 연 화면', 15000);
    await opening();
    assert.equal(await hostEval(`sideClosed()`), true, '열어 두었어도 다시 열면 숨은 채다');
    await hostEval(`document.getElementById('sideMemo').click(), true`);
    await waitFor(async () => !(await hostEval(`sideClosed()`)), '칸이 열림');
    assert.equal(await sideW(), 360, '메모함 탭의 고른 너비');
    await tab('tabArtifact');
    assert.equal(await sideW(), 580);
    await hostEval(`document.querySelector('#switchMenu [data-view="p2"]').click(), true`);
    await waitFor(() => hostEval(`!document.getElementById('tabView').hidden && document.getElementById('tabView').getAttribute('aria-selected') === 'true'`), '보기 탭');
    assert.equal(await sideW(), 580, '보기 탭');
    await shot('04-보기-탭');
  });

  await step('손잡이를 두 번 누르면 지금 탭의 너비만 처음 너비로 돌아간다', async () => {
    const [x, y] = await gripAt();
    await mouse('mousePressed', x, y);
    await mouse('mouseReleased', x, y);
    await mouse('mousePressed', x, y, { clickCount: 2 });
    await mouse('mouseReleased', x, y, { clickCount: 2 });
    await waitFor(async () => (await sideW()) === 520, '넓힌 탭의 처음 너비');
    assert.equal(await hostEval(`document.activeElement?.id`), 'sideGrip', '누르면 손잡이에 초점이 간다');
    assert.deepEqual(await stored(), ['360', null], '넓힌 탭의 기억을 지운다');
    await hostEval(`document.querySelector('[data-close-view]').click(), true`);
    await waitFor(() => hostEval(`document.getElementById('tabView').hidden`), '보기 닫힘');
    // 보기를 닫으면 메모함 탭으로 돌아온다
    assert.equal(await sideW(), 360);
    await hostEval(`document.getElementById('sideGrip').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })), true`);
    assert.equal(await sideW(), 300);
    assert.deepEqual(await stored(), [null, null]);
  });

  await step('손잡이에 초점이 있으면 왼쪽 화살표는 16px 넓히고 오른쪽 화살표는 16px 좁힌다. 한도 밖으로는 가지 않는다', async () => {
    await hostEval(`document.getElementById('sideGrip').focus(), true`);
    await key('ArrowLeft', 'ArrowLeft', 37);
    await key('ArrowLeft', 'ArrowLeft', 37);
    assert.equal(await sideW(), 332);
    await key('ArrowRight', 'ArrowRight', 39);
    assert.equal(await sideW(), 316);
    assert.deepEqual(await stored(), ['316', null], '화살표로 바꾼 너비도 기억한다');
    for (let i = 0; i < 10; i += 1) await key('ArrowRight', 'ArrowRight', 39);
    assert.equal(await sideW(), 240, '가장 좁게');
    for (let i = 0; i < 40; i += 1) await key('ArrowLeft', 'ArrowLeft', 37);
    assert.equal(await sideW(), 740, '가장 넓게');
    assert.equal(await valueNow(), 740);
  });

  await step('창이 좁아지면 보이는 너비만 줄고 고른 너비는 그대로라, 창을 다시 넓히면 돌아온다', async () => {
    await drag(80);
    assert.equal(await sideW(), 660);
    await send('Emulation.setDeviceMetricsOverride', { ...WIDE, width: 1000 });
    // 1000px 의 한도는 1000 - 240(왼쪽 목록) - 320(주 화면) = 440px 이다(창 너비의 60% 인 600px 보다 작다).
    // CSS 의 max-width(60vw)가 먼저 줄일 수 있으므로 화면의 resize 처리가 한도를 고친 것을 기다린다
    await waitFor(() => hostEval(`document.getElementById('sideGrip').getAttribute('aria-valuemax') === '440'`), '창 너비 1000px 의 한도');
    assert.equal(await sideW(), 440);
    assert.equal(await hostEval(`document.getElementById('side').style.getPropertyValue('--side-w')`), '440px', '화면이 넣은 너비');
    assert.equal(await valueNow(), 440);
    assert.deepEqual(await stored(), ['660', null], '고른 너비는 그대로다');
    // 넓힌 탭의 처음 너비도 창을 따른다(1000px 의 40% 는 400px)
    await tab('tabArtifact');
    assert.equal(await sideW(), 400);
    await tab('tabMemo');
    await send('Emulation.setDeviceMetricsOverride', WIDE);
    await waitFor(async () => (await sideW()) === 660, '창을 다시 넓힘');
  });

  await step('칸을 숨기면 손잡이도 숨고, 다시 열면 고른 너비로 나온다', async () => {
    await hostEval(`document.getElementById('sideMemo').click(), true`);
    await waitFor(() => hostEval(`sideClosed()`), '칸 숨김');
    assert.equal(await gripShown(), false);
    await hostEval(`document.getElementById('sideMemo').click(), true`);
    await waitFor(async () => !(await hostEval(`sideClosed()`)), '칸이 열림');
    assert.equal(await gripShown(), true);
    assert.equal(await sideW(), 660);
  });

  await step('좁은 창(390px)이 되면 칸이 접히고, 열면 플러그인 화면 위에 겹치며 손잡이가 없고, 칸은 탭과 상관없이 창 너비를 쓴다', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await waitFor(() => hostEval(`sideClosed()`), '좁아지면 칸이 접힘');
    await hostEval(`document.getElementById('sideMemo').click(), true`);
    await waitFor(async () => !(await hostEval(`sideClosed()`)), '칸이 열림');
    assert.equal(await hostEval(`getComputedStyle(document.getElementById('sideGrip')).display`), 'none', '너비 손잡이');
    assert.equal(await gripShown(), false);
    assert.equal(await hostEval(`document.documentElement.scrollWidth > window.innerWidth`), false, '화면이 옆으로 넘치지 않는다');
    assert.equal(await hostEval(`Math.round(document.getElementById('view').getBoundingClientRect().width) === document.documentElement.clientWidth`), true, '플러그인 화면은 칸이 열려도 창 너비다');
    const full = () => hostEval(`Math.round(document.getElementById('side').getBoundingClientRect().width) === document.documentElement.clientWidth`);
    assert.equal(await full(), true, '메모함 탭');
    await tab('tabArtifact');
    assert.equal(await full(), true, '결과물 탭');
    await shot('05-좁은-창');
    await tab('tabMemo');
    await send('Emulation.setDeviceMetricsOverride', WIDE);
    await waitFor(async () => (await sideW()) === 660, '넓은 창으로 돌아옴');
    assert.equal(await gripShown(), true);
  });

  await step('왼쪽 목록과 오른쪽 칸을 모두 가장 넓게 끌어도 주 화면은 320px 이 남고 화면이 옆으로 넘치지 않는다', async () => {
    const mainW = () => hostEval(`Math.round(document.getElementById('view').getBoundingClientRect().width)`);
    const leftW = () => hostEval(`Math.round(document.getElementById('switchMenuWrap').getBoundingClientRect().width)`);
    const overflow = () => hostEval(`(() => { const d = document.documentElement; const m = document.getElementById('main'); return [d.scrollWidth > d.clientWidth, m.scrollWidth > m.clientWidth]; })()`);
    const valueMax = (want, what) => waitFor(() => hostEval(`document.getElementById('sideGrip').getAttribute('aria-valuemax') === '${want}'`), what);
    // 1100px: 왼쪽 목록이 처음 240px 이면 한도는 1100 - 240 - 320 = 540px 이고, 고른 660px 은 보이는 너비만 줄어든다
    await send('Emulation.setDeviceMetricsOverride', { ...WIDE, width: 1100 });
    await valueMax('540', '1100px 의 한도');
    assert.equal(await sideW(), 540);
    // 왼쪽 목록을 가장 넓게(480px) 끌면 오른쪽 칸의 한도가 바로 따라 줄어든다(1100 - 480 - 320 = 300px)
    await drag(600, 'switchMenuGrip');
    assert.equal(await leftW(), 480, '왼쪽 목록을 가장 넓게');
    await valueMax('300', '왼쪽 목록을 넓힌 뒤의 한도');
    assert.equal(await sideW(), 300);
    assert.deepEqual(await stored(), ['660', null], '왼쪽 목록을 넓혀도 고른 너비는 그대로다');
    await drag(-1000);
    assert.equal(await sideW(), 300, '오른쪽 칸을 가장 넓게');
    assert.equal(await mainW(), 320, '주 화면');
    assert.deepEqual(await overflow(), [false, false], '화면과 가운데 줄이 옆으로 넘치지 않는다');
    await tab('tabArtifact');
    assert.equal(await sideW(), 300, '결과물 탭도 같은 한도');
    assert.equal(await mainW(), 320);
    await shot('06-두-칸-가장-넓게');
    // 1000px 에서는 왼쪽 목록 480px 옆의 남는 폭(1000 - 480 - 320 = 200px)보다 칸의 가장 작은 너비 240px 이 커서 주 화면은 280px 이다
    await send('Emulation.setDeviceMetricsOverride', { ...WIDE, width: 1000 });
    await valueMax('240', '1000px 의 한도');
    assert.deepEqual([await leftW(), await sideW(), await mainW()], [480, 240, 280]);
    assert.deepEqual(await overflow(), [false, false], '1000px 에서도 넘치지 않는다');
    // 왼쪽 목록을 숨기면 한도는 창 너비의 60% 로 돌아간다(1000 - 0 - 320 = 680px 보다 600px 이 작다)
    await hostEval(`document.getElementById('instanceHide').click(), true`);
    await valueMax('600', '왼쪽 목록을 숨긴 뒤의 한도');
    assert.equal(await sideW(), 400, '넓힌 탭의 처음 너비(40vw)');
    // 처음 상태로 돌린다
    await hostEval(`document.getElementById('instanceToggle').click(), true`);
    await hostEval(`document.getElementById('switchMenuGrip').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })), true`);
    await tab('tabMemo');
    await send('Emulation.setDeviceMetricsOverride', WIDE);
    await waitFor(async () => (await leftW()) === 240 && (await sideW()) === 300, '넓은 창으로 돌아옴');
  });

  await step('화면에 스크립트 오류가 없다', async () => {
    assert.deepEqual(problems, []);
  });
} catch (e) {
  exitCode = 1;
  console.log(`중단: ${e.stack ?? e.message}`);
} finally {
  console.log(`
${results.filter((r) => r.startsWith('통과')).length} 통과, ${results.filter((r) => r.startsWith('실패')).length} 실패. 화면 사진: ${shots}`);
  await finish();
}
