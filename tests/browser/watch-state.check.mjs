// 위쪽 줄의 aic watch 표시(rawdev 2026-11-29 "aic watch가 켜져 있는지 사용자가 명확히 인지할 필요가 있어")를 실제 브라우저로 본다.
// 이 컴퓨터의 화면에서는 받는 대화 버튼이 이것을 대신하므로(rawdev 2026-12-24, receiver.check.mjs), 받는 대화를 주지 않는 옛 코어를 흉내 내어 눈이 남는
// 화면을 본다. npm test 에는 넣지 않는다.
//   node tests/browser/watch-state.check.mjs
// 빈 데이터 폴더로 aic start(소스)를 켜고 작업 하나를 연 뒤, 실제 aic watch 를 켜고 끄며 표시가 켜짐, 잠시 꺼짐, 꺼짐으로 바뀌는지,
// 누르면 상태 줄에 다 보이는지, 처음 화면에서는 숨는지, 좁은 창에서 넘치지 않는지 본다. Edge 나 Chrome 이 필요하다. 포트는
// AIC_PORT(기본 4461)와 그다음 번호(브라우저 조종)를 쓴다. 화면 사진은 AIC_SHOTS 폴더에 남긴다.
import '../test-env.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.AIC_PORT ?? 4461);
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-watch-state-'));
const data = path.join(tmp, 'data');
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(shots, { recursive: true });
// 화면의 글은 한국어로 본다(이 컴퓨터의 언어와 상관없이)
const core = spawn(process.execPath, ['--import', 'tsx', 'packages/cli/src/aic.ts', 'start', '--port', String(PORT), '--data', data], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, AIC_NO_BROWSER: '1', AIC_LANG: process.env.AIC_CHECK_LANG ?? 'ko' } });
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
async function hostClick(selector) {
  await waitFor(() => hostEval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && el.getClientRects().length > 0; })()`), selector);
  const p = await hostEval(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  // 마우스를 줄 밖으로 옮긴다. 줄 위에 남으면 팁이 바뀌지 않는다
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 880 });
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
  await waitFor(() => fs.existsSync(path.join(data, 'keys.json')) && coreOut.includes('Press Ctrl+C to stop.'), '코어', 60000);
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
      const init = await fetch(`${U}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpId, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'watch-state-check', version: '1' } } }) });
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

  // 작업 하나를 먼저 만든다(AI 가 열고 사람이 고른 것처럼). 화면은 열자마자 그 작업을 연다
  const opened = await mcp('create_document', { title: 'watch 표시 확인', plugin: 'aic.story' });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const chosen = await api(`/api/starts/${encodeURIComponent(opened.start)}/choose`, { title: opened.title });
  assert.equal(chosen.ok, true, JSON.stringify(chosen));
  const doc = chosen.start.document;
  let base = chosen.start.revision;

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
  // 옛 코어: 받는 대화를 묻는 주소가 없다
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `{ const real = window.fetch; window.fetch = (u, o) => (/\\/receiver$/.test(String(u)) ? Promise.resolve(new Response('{}', { status: 404 })) : real(u, o)); }` });
  await send('Page.navigate', { url: `${U}/#key=${keys.human}` });
  await waitFor(() => hostEval(`document.getElementById('status').textContent !== '연결하는 중'`), '화면', 15000);
  await waitFor(() => hostEval(`document.getElementById('workTitle').textContent === 'watch 표시 확인' && renderedRevs.size > 0 && drawnRev !== null`), '작업이 열리고 그려짐', 20000);
  const visible = (selector) => hostEval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && el.getClientRects().length > 0; })()`);

  const state = () => hostEval(`(() => { const el = document.getElementById('watchState'); return el.hidden ? 'hidden' : el.dataset.watch; })()`);
  const label = () => hostEval(`document.getElementById('watchState').getAttribute('aria-label')`);
  let watcher = null;
  const startWatch = () => {
    watcher = spawn(process.execPath, ['--import', 'tsx', 'packages/cli/src/aic.ts', 'watch', '--document', doc, '--port', String(PORT), '--data', data], { cwd: root, stdio: 'ignore', env: { ...process.env, AIC_KEY: '', AIC_URL: '' } });
  };

  const colorOf = (v) => hostEval(`(() => { const s = document.createElement('span'); s.style.color = 'var(${v})'; document.body.append(s); const c = getComputedStyle(s).color; s.remove(); return c; })()`);
  const iconColor = () => hostEval(`getComputedStyle(document.getElementById('watchState')).color`);

  await step('이 작업을 지켜보는 aic watch 가 없고 AI 가 이 작업에서 한 일도 없으면 꺼짐(경고색)이다', async () => {
    await waitFor(async () => (await state()) === 'off', '꺼짐', 10000);
    assert.match(await label(), /^AI 에게 알림 꺼짐: /);
    assert.equal(await hostEval(`document.getElementById('watchState').title`), await label());
    assert.equal(await iconColor(), await colorOf('--warn'));
    await shot('01-꺼짐');
  });

  // 꺼짐이 작은 아이콘 색만으로는 눈에 띄지 않았다(rawdev 2026-12-04). 경고색 테두리, 옅은 경고색 바탕, 굵은 선, 조금 큰 아이콘이다
  const offLook = () => hostEval(`(() => { const el = document.getElementById('watchState'); const s = getComputedStyle(el); const svg = getComputedStyle(el.querySelector('svg')); const r = el.getBoundingClientRect(); return { border: s.borderTopColor, background: s.backgroundColor, stroke: svg.strokeWidth, icon: svg.width, box: r.width + 'x' + r.height, animation: s.animationName }; })()`);
  await step('꺼짐은 경고색 테두리와 옅은 경고색 바탕, 굵은 선, 조금 큰 아이콘이고 버튼 크기는 그대로다', async () => {
    const look = await offLook();
    assert.equal(look.border, await colorOf('--warn'));
    assert.notEqual(look.background, 'rgba(0, 0, 0, 0)', '바탕이 있다');
    assert.equal(look.stroke, '2px');
    assert.equal(look.icon, '18px');
    assert.equal(look.box, '28x28');
    assert.equal(look.animation, 'none', '계속 움직이지 않는다');
  });

  // 선택을 AI 에게 보낸 뒤의 안내가 흐린 글이라 지나치기 쉬웠다(rawdev 2026-12-04). shareSelection 이 부르는 것과 같은 setStatus 를 부른다
  const SENT = `t('선택 {selection} 을 AI 에게 보냈습니다. 반응이 없으면 대화창에서 "화면에서 보낸 것 읽어 줘" 라고 말하세요', { selection: 'sel-9' })`;
  const statusLook = () => hostEval(`(() => { const s = document.getElementById('status'); const c = getComputedStyle(s); const n = s.querySelector('.status-notice'); const h = document.querySelector('header').getBoundingClientRect(); const w = document.getElementById('watchState').getBoundingClientRect(); const r = s.getBoundingClientRect(); return { notice: s.classList.contains('has-notice'), color: c.color, weight: c.fontWeight, background: n ? getComputedStyle(n).backgroundColor : null, cut: s.scrollWidth > s.clientWidth, widths: s.scrollWidth + '/' + s.clientWidth, header: Math.round(h.height), sameRow: r.top < w.bottom && r.bottom > w.top, lines: n ? Math.round((n.getBoundingClientRect().height - 2) / parseFloat(getComputedStyle(n).lineHeight)) : 0 }; })()`);
  await step('선택을 보낸 뒤의 안내는 본문 색의 굵은 글이 옅은 강조색 바탕에 보이고, 줄지 않으며 위쪽 줄을 두 줄로 나누지 않는다', async () => {
    const before = await statusLook();
    await hostEval(`setStatus(${SENT}, false, true, null, true)`);
    const look = await statusLook();
    assert.equal(look.notice, true);
    assert.equal(look.color, await colorOf('--text'));
    assert.equal(look.weight, '600');
    assert.notEqual(look.background, 'rgba(0, 0, 0, 0)');
    assert.equal(look.cut, false);
    assert.equal(look.sameRow, true, 'aic watch 표시와 같은 줄에 있다');
    // 버튼이 늘어 글 한 줄은 다 들지 않는다. 두 줄까지는 위쪽 줄의 높이 안이다
    assert.ok(look.lines >= 1 && look.lines <= 2, `안내는 두 줄까지다(${look.lines})`);
    assert.ok(look.header <= before.header + 14, `위쪽 줄이 높아지지 않는다(${before.header} -> ${look.header})`);
    await shot('05-선택-보냄-안내');
  });

  await step('좁은 창에서는 안내가 줄을 바꿔 다 보이고 옆으로 넘치지 않는다', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await sleep(300);
    const look = await statusLook();
    assert.equal(look.cut, false, `상태 줄이 잘린다(${look.widths})`);
    assert.ok(look.lines >= 2, `줄을 바꾼다(${look.lines})`);
    assert.equal(await hostEval(`document.documentElement.scrollWidth > window.innerWidth`), false, await hostEval(`document.documentElement.scrollWidth + '/' + window.innerWidth`));
    await shot('06-선택-보냄-안내-좁은-창');
    await send('Emulation.setDeviceMetricsOverride', WIDE);
  });

  await step('어두운 화면에서도 안내와 꺼짐 표시의 글과 테두리가 그 화면의 색이다', async () => {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await sleep(200);
    const look = await statusLook();
    assert.equal(look.color, await colorOf('--text'));
    assert.notEqual(look.background, 'rgba(0, 0, 0, 0)');
    assert.equal((await offLook()).border, await colorOf('--warn'));
    await shot('07-어두운-화면');
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  });

  await step('notice 를 주지 않은 다음 글은 원래의 흐린 글이다', async () => {
    await hostEval(`setStatus('보통 글')`);
    const look = await statusLook();
    assert.equal(look.notice, false);
    assert.equal(look.color, await colorOf('--muted'));
    assert.equal(look.background, null);
  });

  await step('aic watch 가 AI 를 깨우고 끝나면 잠시 꺼짐(흐린 색)이고, 2분이 지나면 꺼짐이다', async () => {
    // 첫 aic watch 는 작업을 시작한 결과로 AI 를 깨우고 바로 끝난다
    startWatch();
    const code = await new Promise((r) => watcher.on('exit', r));
    assert.equal(code, 0);
    await waitFor(async () => (await state()) === 'busy', '잠시 꺼짐', 10000);
    assert.match(await label(), /^AI 가 일하는 중이라 알림이 잠시 꺼져 있습니다/);
    assert.equal(await iconColor(), await colorOf('--muted'));
    assert.equal(await hostEval(`watchStateNow(activityState.ai, Date.now() + 3 * 60 * 1000)`), 'off');
    await shot('02-잠시-꺼짐');
  });

  await step('aic watch 를 켜면 켜짐(강조색)으로 바뀐다', async () => {
    startWatch();
    await waitFor(async () => (await state()) === 'on', '켜짐', 20000);
    assert.match(await label(), /^AI 에게 알림 켜짐: /);
    assert.equal(await iconColor(), await colorOf('--accent'));
    await shot('03-켜짐');
  });

  await step('누르면 상태 줄에 줄이지 않고 다 보인다', async () => {
    await hostClick('#watchState');
    const s = await hostEval(`(() => { const s = document.getElementById('status'); return { text: s.textContent, wrap: s.classList.contains('wrap'), cut: s.scrollWidth > s.clientWidth }; })()`);
    assert.equal(s.text, await label());
    assert.equal(s.wrap, true);
    assert.equal(s.cut, false);
  });

  await step('aic watch 가 끝나면 다시 잠시 꺼짐으로 바뀐다(Claude Code 는 깨운 뒤 AI 가 다시 켠다)', async () => {
    watcher.kill();
    await waitFor(async () => (await state()) === 'busy', '잠시 꺼짐', 15000);
  });

  // 이 AI 의 aic watch 가 돌고 있지만 다른 작업을 지켜보는 때(rawdev 2026-12-07). Codex 에서 "aic 시작" 뒤 watch 가 사람이 보던 작업을 지켜보지 않았는데
  // 눈 아이콘은 꺼짐이라 watch 가 돌고 있는지조차 알 수 없었다
  let otherWatcher = null;
  const eyeOpen = () => hostEval(`!document.querySelector('#watchState svg').innerHTML.includes('l11-11')`);
  await step('이 AI 의 aic watch 가 다른 작업을 지켜보면 그 작업의 이름과 함께 "다른 작업을 지켜보는 중" 이다. 눈은 뜨고 경고색 점선 테두리다', async () => {
    const other = await api('/api/documents', { title: '다른 작업', plugin: 'aic.story' });
    assert.ok(other.documentId, JSON.stringify(other));
    otherWatcher = spawn(process.execPath, ['--import', 'tsx', 'packages/cli/src/aic.ts', 'watch', '--document', other.documentId, '--port', String(PORT), '--data', data], { cwd: root, stdio: 'ignore', env: { ...process.env, AIC_KEY: '', AIC_URL: '' } });
    await waitFor(async () => (await state()) === 'other', '다른 작업을 지켜보는 중', 20000);
    assert.equal(await label(), 'AI 가 다른 작업(다른 작업)의 알림을 받는 중입니다. 이 작업에서 보낸 것은 AI 가 바로 알지 못합니다. AI 에게 이 작업에서 일해 달라고 하세요');
    assert.equal(await eyeOpen(), true, '눈은 뜬 아이콘이다');
    assert.equal(await iconColor(), await colorOf('--warn'));
    const look = await hostEval(`(() => { const s = getComputedStyle(document.getElementById('watchState')); return { border: s.borderTopColor, style: s.borderTopStyle, box: document.getElementById('watchState').getBoundingClientRect().width }; })()`);
    assert.deepEqual(look, { border: await colorOf('--warn'), style: 'dashed', box: 28 });
    await shot('08-다른-작업');
    // 이 작업도 지켜보면 켜짐이 먼저다
    startWatch();
    await waitFor(async () => (await state()) === 'on', '켜짐이 먼저', 20000);
    watcher.kill();
    await waitFor(async () => (await state()) !== 'on', '이 작업의 watch 가 끝남', 15000);
  });

  await step('다른 작업의 aic watch 도 끝나면 "다른 작업" 이 아니다(어느 작업에서도 돌지 않음)', async () => {
    otherWatcher.kill();
    await waitFor(async () => ['busy', 'off'].includes(await state()), '다른 작업의 watch 가 끝남', 15000);
    assert.equal(await eyeOpen(), false);
  });

  await step('좁은 창에서도 표시가 보이고 화면이 옆으로 넘치지 않는다', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await sleep(300);
    assert.equal(await visible('#watchState'), true);
    assert.equal(await hostEval(`document.documentElement.scrollWidth > window.innerWidth`), false);
    await shot('04-좁은-창');
    await send('Emulation.setDeviceMetricsOverride', WIDE);
  });

  await step('처음 화면(작업 목록)에서는 숨는다', async () => {
    await hostEval(`showHome()`);
    assert.equal(await state(), 'hidden');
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
