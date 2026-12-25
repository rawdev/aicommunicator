// 좁은 창(휴대폰, 세로 태블릿)의 호스트 화면 배치(host-screen.md 2.1절의 "좁은 창", rawdev 2026-12-21)를 실제 브라우저로 본다.
// npm test 에는 넣지 않는다.
//   node tests/browser/narrow-layout.check.mjs
// 빈 데이터 폴더로 코어(소스)를 켜고 aic.story 작업에 화면 둘을 둔 뒤, 넓은 창(1300px)에서 왼쪽 화면 목록, 플러그인 화면, 오른쪽 칸이 옆으로
// 놓이는 것을 적어 두고, 터치를 켠 휴대폰 세로(375x812)와 태블릿 세로(768x1024)에서 플러그인 화면이 창 너비를 다 쓰는지, 두 칸이 접힌 채
// 시작하는지, 위쪽 줄의 버튼을 탭하면 칸이 플러그인 화면 위에 겹쳐 열리고 다른 칸은 접히는지, AI 연결 칸이 스스로 열리지 않는지, 화면이
// 옆으로 넘치지 않는지, 넓은 창의 기억을 바꾸지 않는지 본다. 끝으로 넓은 창으로 돌아오면 처음과 같은 배치인지 본다. Edge 나 Chrome 이
// 필요하다. 포트는 AIC_PORT(기본 4479)와 그다음 번호(브라우저 조종)를 쓴다. 화면 사진은 AIC_SHOTS 폴더(없으면 임시 폴더 아래
// aic-narrow-layout-shots-*)에 남긴다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.AIC_PORT ?? 4479);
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-narrow-layout-'));
const data = path.join(tmp, 'data');
// 화면 사진은 끝난 뒤에도 남긴다(임시 데이터 폴더는 지운다)
const shots = process.env.AIC_SHOTS ?? fs.mkdtempSync(path.join(os.tmpdir(), 'aic-narrow-layout-shots-'));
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
      const init = await fetch(`${U}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpId, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'narrow-layout-check', version: '1' } } }) });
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

  // 작업 하나를 만들고(AI 가 열고 사람이 고른 것처럼) 화면을 하나 더해 왼쪽 목록에 두 줄이 있게 한다
  const opened = await mcp('create_document', { title: '좁은 창 배치 확인', plugin: 'aic.story' });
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
  const WIDE = { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false };
  // 화소 비율은 1 로 둔다. 머리 없는 Edge 에서 2 로 흉내 내면 다른 프로세스에서 그리는 플러그인 화면(sandbox iframe)이 iframe 너비의 절반
  // 칸에만 그려진다(iframe 과 그 안의 창 너비는 375px 로 맞다). 흉내의 문제이고 배치의 문제가 아니다
  const PHONE = { width: 375, height: 812, deviceScaleFactor: 1, mobile: true };
  const TABLET = { width: 768, height: 1024, deviceScaleFactor: 1, mobile: true };
  /** 터치 기기처럼 보이게 하거나 되돌린다. */
  const device = async (metrics, touch) => {
    await send('Emulation.setDeviceMetricsOverride', metrics);
    await send('Emulation.setTouchEmulationEnabled', { enabled: touch, ...(touch ? { maxTouchPoints: 5 } : {}) });
  };
  let loads = 0;
  // 주소가 해시만 다르면 브라우저가 문서를 다시 읽지 않으므로 매번 다른 쿼리를 붙여 새로 연다. 앞 문서에 표시를 남겨 새 문서인지 본다
  const open = async () => {
    await hostEval(`window.__oldPage = true`);
    await send('Page.navigate', { url: `${U}/?load=${++loads}#key=${keys.human}` });
    await waitFor(() => hostEval(`!window.__oldPage && document.readyState === 'complete'`), '새로 읽음', 15000);
    await waitFor(() => hostEval(`document.getElementById('status').textContent !== '연결하는 중'`), '화면', 15000);
    await waitFor(() => hostEval(`document.getElementById('workTitle').textContent === '좁은 창 배치 확인'`), '작업이 열림', 15000);
    await waitFor(() => hostEval(`!document.getElementById('side').hidden && document.querySelectorAll('#switchMenu button[data-instance]').length === 2`), '오른쪽 칸 버튼과 두 화면', 15000);
  };
  /** 세 칸의 상자(x, 너비, 높이)와 놓임. 숨은 칸은 너비가 0 이다. */
  const boxes = () =>
    hostEval(`(() => {
      const b = (id) => { const e = document.getElementById(id); const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), position: getComputedStyle(e).position }; };
      return { client: document.documentElement.clientWidth, main: b('main'), list: b('switchMenuWrap'), view: b('view'), side: b('side'), guide: b('guidePanel'), overflow: document.documentElement.scrollWidth > window.innerWidth };
    })()`);
  const stored = () => hostEval(`[localStorage.getItem('aic.instancePanel.collapsed')]`);
  /**
   * 손가락으로 버튼의 가운데를 탭한다(터치 흉내가 켜져 있어야 한다). 그 자리에 버튼이 보이는지(다른 칸에 가려지지 않았는지) 먼저 보고,
   * 탭이 버튼의 click 으로 이어질 때까지 기다린다.
   */
  const tap = async (elementId) => {
    const [x, y, hit] = await hostEval(`(() => {
      const el = document.getElementById(${JSON.stringify(elementId)});
      const r = el.getBoundingClientRect();
      const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
      window.__tapped = false;
      el.addEventListener('click', () => { window.__tapped = true; }, { once: true });
      return [x, y, el.contains(document.elementFromPoint(x, y))];
    })()`);
    assert.equal(hit, true, `${elementId} 버튼이 탭할 자리에 보인다`);
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await waitFor(() => hostEval(`window.__tapped`), `${elementId} 탭`);
    await sleep(100);
  };
  const listOpen = () => hostEval(`!document.getElementById('switchMenuWrap').classList.contains('collapsed')`);
  const sideOpen = () => hostEval(`!sideClosed()`);

  let wide;
  await step('넓은 창(1300px)에서는 왼쪽 화면 목록, 플러그인 화면, 오른쪽 칸이 옆으로 놓인다', async () => {
    await device(WIDE, false);
    await open();
    // 넓은 창에서 오른쪽 칸을 열어 둔다. 이 기억(목록 보임, 칸 열림)은 좁은 창을 지나도 바뀌지 않아야 한다
    if (!(await sideOpen())) await hostEval(`document.getElementById('sideMemo').click(), true`);
    await waitFor(sideOpen, '오른쪽 칸이 열림');
    if (await hostEval(`!document.getElementById('guidePanel').hidden`)) await hostEval(`document.getElementById('guideClose').click(), true`);
    wide = await boxes();
    assert.equal(wide.list.position, 'static');
    assert.equal(wide.side.position, 'static');
    assert.equal(wide.list.x, 0);
    assert.equal(wide.list.w, 240, '왼쪽 목록의 처음 너비');
    assert.equal(wide.side.w, 300, '오른쪽 칸의 처음 너비');
    assert.equal(wide.view.x, wide.list.w, '플러그인 화면은 목록 바로 옆');
    assert.equal(wide.view.w, wide.client - wide.list.w - wide.side.w, '플러그인 화면은 두 칸 사이의 너비');
    assert.equal(wide.side.x, wide.client - wide.side.w);
    assert.deepEqual(await stored(), [null]);
    await shot('01-넓은-창');
  });

  for (const [name, metrics, shotName] of [
    ['휴대폰 세로(375x812)', PHONE, '02-휴대폰'],
    ['태블릿 세로(768x1024)', TABLET, '03-태블릿'],
  ]) {
    await step(`${name}, 터치: 플러그인 화면이 창 너비를 다 쓰고, 두 칸과 AI 연결 칸은 접힌 채 시작한다`, async () => {
      await device(metrics, true);
      await open();
      assert.equal(await hostEval(`navigator.maxTouchPoints > 0 && matchMedia('(pointer: coarse)').matches`), true, '터치 기기로 보인다');
      const b = await boxes();
      assert.equal(b.client, metrics.width);
      assert.equal(await listOpen(), false, '왼쪽 목록은 접혀 있다');
      assert.equal(await sideOpen(), false, '오른쪽 칸은 접혀 있다');
      assert.equal(b.view.x, 0);
      assert.equal(b.view.w, metrics.width, '플러그인 화면의 너비');
      assert.deepEqual([b.view.y, b.view.h], [b.main.y, b.main.h], '플러그인 화면은 위쪽 줄 아래의 높이를 다 쓴다');
      assert.equal(b.main.y + b.main.h, metrics.height, '창 아래 끝까지');
      assert.equal(b.overflow, false, '화면이 옆으로 넘치지 않는다');
      // AI 연결 칸은 접혀 있다. 이 확인에서는 AI 가 이미 연결했으므로, AI 가 연결하기 전에도 좁은 창에서는 스스로 열지 않는 것은
      // tests/e2e/host-narrow.test.ts 가 본다
      await sleep(800);
      assert.equal(await hostEval(`document.getElementById('guidePanel').hidden`), true, 'AI 연결 칸');
      // 위쪽 줄의 버튼은 그대로 있다
      for (const btn of ['instanceToggle', 'sideMemo', 'sideArtifact', 'guideOpen']) {
        assert.equal(await hostEval(`(() => { const r = document.getElementById('${btn}').getBoundingClientRect(); return r.width > 0 && r.right <= window.innerWidth; })()`), true, btn);
      }
      await shot(`${shotName}-처음`);
    });

    await step(`${name}, 터치: 버튼을 탭하면 칸이 플러그인 화면 위에 겹쳐 열리고, 다른 칸을 열면 앞의 칸은 접힌다`, async () => {
      const panelW = Math.min(metrics.width, 420);
      await tap('instanceToggle');
      await waitFor(listOpen, '왼쪽 목록이 열림');
      let b = await boxes();
      assert.equal(b.list.position, 'absolute');
      assert.deepEqual([b.list.x, b.list.w], [0, panelW], '왼쪽 목록의 자리와 너비');
      assert.equal(b.list.h, b.view.h, '목록은 플러그인 화면의 높이만큼');
      assert.deepEqual([b.view.x, b.view.w, b.view.h], [0, metrics.width, b.main.h], '목록이 열려도 플러그인 화면은 그대로다');
      assert.equal(b.overflow, false);
      await shot(`${shotName}-목록`);
      await tap('sideMemo');
      await waitFor(sideOpen, '오른쪽 칸이 열림');
      assert.equal(await listOpen(), false, '오른쪽 칸을 열면 목록은 접힌다');
      b = await boxes();
      assert.equal(b.side.position, 'absolute');
      assert.deepEqual([b.side.x, b.side.w], [metrics.width - panelW, panelW], '오른쪽 칸의 자리와 너비');
      assert.deepEqual([b.view.x, b.view.w], [0, metrics.width]);
      assert.equal(b.overflow, false);
      await shot(`${shotName}-메모함`);
      await tap('sideArtifact');
      b = await boxes();
      assert.equal(b.side.w, panelW, '넓히는 결과물 탭도 같은 너비');
      await tap('instanceToggle');
      await waitFor(listOpen, '왼쪽 목록이 다시 열림');
      assert.equal(await sideOpen(), false, '목록을 열면 오른쪽 칸은 접힌다');
      // 목록 머리의 숨기기 버튼으로 닫는다
      await tap('instanceHide');
      await waitFor(async () => !(await listOpen()), '왼쪽 목록이 닫힘');
      await tap('guideOpen');
      await waitFor(() => hostEval(`!document.getElementById('guidePanel').hidden`), 'AI 연결 칸이 열림');
      b = await boxes();
      assert.equal(b.guide.w, metrics.width, 'AI 연결 칸의 너비');
      assert.equal(b.overflow, false);
      await shot(`${shotName}-AI-연결`);
      await hostEval(`document.getElementById('guideClose').click(), true`);
      assert.deepEqual(await stored(), [null], '좁은 창에서 열고 닫은 것은 넓은 창의 기억을 바꾸지 않는다');
    });
  }

  await step('넓은 창으로 돌아오면 목록은 기억한 대로 열리고, 오른쪽 칸은 접힌 채이며, 칸을 열면 처음과 같은 배치다', async () => {
    // 좁은 창에서 목록과 칸을 모두 접은 채 넓혀 change 처리로 되돌아오는지 본다
    assert.equal(await listOpen(), false);
    assert.equal(await sideOpen(), false);
    await device(WIDE, false);
    await waitFor(listOpen, '목록이 기억대로 열림');
    // 태블릿 크기에서 화면을 새로 열었고 넓은 창에서는 아직 열지 않았다
    assert.equal(await sideOpen(), false, '오른쪽 칸은 기억하지 않는다');
    await hostEval(`document.getElementById('sideMemo').click(), true`);
    await waitFor(sideOpen, '오른쪽 칸이 열림');
    if (await hostEval(`!document.getElementById('guidePanel').hidden`)) await hostEval(`document.getElementById('guideClose').click(), true`);
    // 좁은 창에서 마지막에 고른 탭은 결과물(칸을 넓히는 탭)이다. 처음과 견주려고 메모함 탭으로 돌린다
    await hostEval(`document.getElementById('tabMemo').click(), true`);
    await sleep(200);
    // 위쪽에 알림 띠가 더 붙으면 세로 자리는 달라질 수 있으므로 가로 배치만 견준다
    const across = (b) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, typeof v === 'object' ? { x: v.x, w: v.w, position: v.position } : v]));
    assert.deepEqual(across(await boxes()), across(wide));
    await shot('04-넓은-창으로-돌아옴');
    // 좁아졌다가 넓어지면 연 채로 돌아온다
    await device(PHONE, true);
    await waitFor(async () => !(await sideOpen()), '좁아지면 접힘');
    await device(WIDE, false);
    await waitFor(sideOpen, '넓어지면 연 채로 돌아옴');
    // 새로 열면 오른쪽 칸은 접혀 있고, 열면 같다
    await open();
    assert.equal(await sideOpen(), false, '새로 열면 접힌 채다');
    await hostEval(`document.getElementById('sideMemo').click(), true`);
    await waitFor(sideOpen, '오른쪽 칸이 열림');
    if (await hostEval(`!document.getElementById('guidePanel').hidden`)) await hostEval(`document.getElementById('guideClose').click(), true`);
    await sleep(200);
    assert.deepEqual(across(await boxes()), across(wide));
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
