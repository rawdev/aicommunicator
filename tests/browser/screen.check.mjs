// 실제 브라우저로 사람의 조작을 끝까지 돌려 본다(011 13절 2단계의 끝 조건). npm test 에는 넣지 않는다.
//   npm run check:screen
// Edge 나 Chrome 이 필요하다. 다른 곳에 있으면 AIC_BROWSER 에 경로를 적는다. 화면 사진은 AIC_SHOTS 폴더에 남긴다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.AIC_PORT ?? 4399);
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-screen-'));
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(shots, { recursive: true });
// 화면의 글은 한국어로 본다(이 컴퓨터의 언어와 상관없이). AIC_CHECK_LANG=en 이면 영어 화면을 띄워 눈으로 본다
// 이 시험은 사람과 AI 가 번갈아 고치고 AI 의 옮기기 제안에 사람이 답하는 흐름을 본다. 그래서 커서를 끈 코어로 돌린다(AIC_CURSOR=off, 032 33절 8번,
// 11번의 "커서를 끈 코어"). 커서를 켠 화면(AI 작업 중 띠, [가져오기], 읽기만 하는 주 화면)은 tips.check.mjs, work-files.check.mts 와
// tests/e2e/cursor.test.ts 가 본다
const core = spawn(process.execPath, ['--import', 'tsx', 'packages/core/src/main.ts', '--port', String(PORT), '--data', path.join(tmp, 'data')], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, AIC_NO_BROWSER: '1', AIC_CURSOR: 'off', AIC_LANG: process.env.AIC_CHECK_LANG ?? 'ko' } });
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, '--window-size=1400,1100', 'about:blank'], { stdio: 'ignore' });

let exitCode = 0;
const results = [];
function finish() {
  core.kill();
  browser.kill();
  setTimeout(() => {
    try {
      if (!process.env.AIC_SHOTS) fs.rmSync(tmp, { recursive: true, force: true });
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

await waitFor(() => fs.existsSync(path.join(tmp, 'data/mcp.json')), '코어', 30000);
await waitFor(async () => (await fetch(`${U}/`)).ok, '코어 응답', 15000);
const keys = JSON.parse(fs.readFileSync(path.join(tmp, 'data/keys.json'), 'utf8'));

const H = (k) => ({ authorization: `Bearer ${k}`, 'content-type': 'application/json' });
let doc;
let reqNo = 0;
async function concept(key = keys.human) {
  return (await fetch(`${U}/api/documents/${doc}/concept`, { headers: H(key) })).json();
}
async function aiOp(steps, extra = {}) {
  const base = (await concept(keys.ai)).base;
  const r = await (await fetch(`${U}/api/documents/${doc}/operations`, { method: 'POST', headers: H(keys.ai), body: JSON.stringify({ requestId: `ai-${(reqNo += 1)}`, base, steps, ...extra }) })).json();
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}

async function humanOp(steps) {
  const base = (await concept(keys.human)).base;
  const r = await (await fetch(`${U}/api/documents/${doc}/operations`, { method: 'POST', headers: H(keys.human), body: JSON.stringify({ requestId: `human-${(reqNo += 1)}`, base, steps }) })).json();
  assert.equal(r.ok, true, `${JSON.stringify(steps)} ${JSON.stringify(r)}`);
  return r;
}

/** AI 의 MCP 호출. 결과물 만들기와 선택 읽기는 MCP 도구로만 한다. */
let mcpSession = null;
let mcpId = 0;
async function mcp(tool, args) {
  const headers = { ...H(keys.ai), accept: 'application/json, text/event-stream' };
  if (!mcpSession) {
    const init = await fetch(`${U}/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpId, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'screen-check', version: '1' } } }),
    });
    mcpSession = init.headers.get('mcp-session-id');
    await init.text();
    await (await fetch(`${U}/mcp`, { method: 'POST', headers: { ...headers, 'mcp-session-id': mcpSession }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) })).text();
  }
  const r = await fetch(`${U}/mcp`, {
    method: 'POST',
    headers: { ...headers, 'mcp-session-id': mcpSession },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpId, method: 'tools/call', params: { name: tool, arguments: args } }),
  });
  const j = await r.json();
  if (j.error) throw new Error(JSON.stringify(j.error));
  return j.result.content[0].text;
}

// 브라우저 조종. 플러그인 화면은 sandbox 라 따로 붙는다.
const list = await waitFor(async () => {
  const t = await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json();
  return t.find((x) => x.type === 'page') ? t : null;
}, '브라우저', 15000);
const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let id = 0;
const waiting = new Map();
let frameSession = null;
const problems = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) {
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  }
  if (m.method === 'Target.attachedToTarget' && m.params.targetInfo.type === 'iframe') {
    frameSession = m.params.sessionId;
    send('Runtime.enable', {}, frameSession);
  }
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
};
function send(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const i = ++id;
    waiting.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}
await send('Runtime.enable');
await send('Page.enable');
await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
// 창 크기 옵션이 늘 듣지는 않아서 넓은 화면을 직접 정한다. 메모의 배치는 넓은 화면의 것이다.
const WIDE = { width: 1400, height: 1100, deviceScaleFactor: 1, mobile: false };
await send('Emulation.setDeviceMetricsOverride', WIDE);

async function frameEval(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, frameSession);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
/** 호스트 화면(메모함 칸과 경고창)은 플러그인 화면 밖에 있다. */
async function hostEval(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function hostClick(selector, text) {
  // 막 나타난 요소(옮기기 목록)는 플러그인 화면(따로 도는 sandbox iframe) 위에 겹친다. 브라우저가 겹친 영역을 갱신하기 전에
  // 누르면 mousedown 이 아래 iframe 으로 가서 click 이 생기지 않는다(드문 "그만 기다리기" 띠 실패의 원인). 두 프레임 기다린 뒤 누른다.
  await waitFor(() => hostEval(`!!document.querySelector(${JSON.stringify(selector)})`), `${selector} ${text ?? ''}`);
  await hostEval(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
  const p = await waitFor(() => hostEval(`(() => {
    const all = [...document.querySelectorAll(${JSON.stringify(selector)})];
    const el = ${text === undefined ? 'all[0]' : `all.find((x) => x.textContent.includes(${JSON.stringify(text)}))`};
    if (!el) return null;
    el.scrollIntoView({ block: 'nearest' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`), `${selector} ${text ?? ''}`);
  await clickAt(p.x, p.y);
}
/** 오른쪽 칸(작업 의도, 메모함, 결과물, 보기)은 숨긴 채 시작한다(rawdev 2026-11-24). 위쪽 줄의 버튼으로 그 탭을 연다. */
async function openSidePanel(tab = 'memo') {
  const open = () => hostEval(`!sideClosed() && sideTab === ${JSON.stringify(tab)}`);
  if (await open()) return;
  if (await hostEval('sideClosed()')) await hostClick(tab === 'artifact' ? '#sideArtifact' : '#sideMemo');
  if (!(await open())) await hostClick(`#tab${tab[0].toUpperCase()}${tab.slice(1)}`);
  await waitFor(open, `오른쪽 칸의 ${tab} 탭`);
}
/** 오른쪽 칸을 닫는다. 보이는 탭의 위쪽 줄 버튼을 한 번 더 누르면 닫힌다. */
async function closeSidePanel() {
  if (await hostEval('sideClosed()')) return;
  await hostClick((await hostEval('sideTab')) === 'artifact' ? '#sideArtifact' : '#sideMemo');
  // 보기 탭이었으면 앞의 누름은 메모함 탭을 연 것이다
  if (!(await hostEval('sideClosed()'))) await hostClick('#sideMemo');
  await waitFor(() => hostEval('sideClosed()'), '오른쪽 칸 닫힘');
}
/** 메모함의 메모는 앞 세 줄만 보이고 도구가 숨어 있다. 메모를 눌러 편다. */
async function openMemoItem() {
  await openSidePanel('memo');
  if (await hostEval(`!!document.querySelector('#memos .memo-item.open')`)) return;
  await hostClick('#memos .memo-item.closed');
  await waitFor(() => hostEval(`!!document.querySelector('#memos .memo-item.open')`), '메모 펼침');
}
async function frameOffset() {
  const r = await send('Runtime.evaluate', { expression: `(() => { const b = document.getElementById('view').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`, returnByValue: true });
  return r.result.value;
}
/** 그 글자를 담은 요소의 가운데 좌표. 화면 안으로 스크롤해 둔다. */
async function locate(selector, text) {
  const off = await frameOffset();
  const p = await waitFor(() => frameEval(`(() => {
    const all = [...document.querySelectorAll(${JSON.stringify(selector)})];
    const el = ${text === undefined ? 'all[0]' : `all.find((x) => x.textContent.includes(${JSON.stringify(text)}))`};
    if (!el) return null;
    el.scrollIntoView({ block: 'nearest' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, w: r.width, h: r.height };
  })()`), `${selector} ${text ?? ''}`);
  return { ...p, x: p.x + off.x, y: p.y + off.y, left: p.left + off.x, top: p.top + off.y };
}
async function clickAt(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}
async function click(selector, text) {
  const p = await locate(selector, text);
  await clickAt(p.x, p.y);
}
/** 이야기 화면은 사실과 장면을 탭으로 나눠 하나만 그린다(처음에는 장면). 그 탭을 눌러 그려지기를 기다린다. 화면을 다시 올리면 장면으로 돌아간다. */
async function showTab(which) {
  const shown = () => frameEval(`document.getElementById('tab-${which}')?.getAttribute('aria-selected') === 'true'`);
  if (await shown()) return;
  await click(`#tab-${which}`);
  await waitFor(shown, `${which} 탭`);
}
/** 이야기 화면은 펼친 줄 하나만 글 줄과 도구를 보이고 나머지는 앞 글만 보인다. 그 id 의 줄을 눌러 펼친다. */
async function openRowById(id) {
  const open = () => frameEval(`(() => { const r = document.querySelector('[data-row="${id}"]'); return !!r && !r.classList.contains('row-closed'); })()`);
  if (await open()) return;
  await click(`[data-row="${id}"] .row-preview`);
  await waitFor(open, `줄 ${id} 펼침`);
}
/** 그 글이 든 줄을 펼친다. */
async function openRowOf(text) {
  const shown = () => frameEval(`[...document.querySelectorAll('.line-text')].some((x) => x.textContent.includes(${JSON.stringify(text)}))`);
  if (await shown()) return;
  await click('[data-row].row-closed .row-preview', text);
  await waitFor(shown, `"${text}" 줄 펼침`);
}
/** 장면 목록의 보기 전환(목록, 이어 읽기, 일어난 차례)과 장면 도구는 [⋯] 메뉴에 접혀 있다(rawdev 2026-11-24). 그 메뉴를 연다. */
async function openSceneMenu() {
  const open = () => frameEval(`document.querySelector('details[data-more="scene"]')?.open === true`);
  if (await open()) return;
  await click('details[data-more="scene"] > summary');
  await waitFor(open, '장면 메뉴');
}
/** [⋯] 메뉴는 고른 뒤에도 열린 채라 아래의 줄을 가린다. 닫는다. */
async function closeSceneMenu() {
  const open = () => frameEval(`document.querySelector('details[data-more="scene"]')?.open === true`);
  if (!(await open())) return;
  await click('details[data-more="scene"] > summary');
  await waitFor(async () => !(await open()), '장면 메뉴 닫힘');
}
/** 왼쪽의 인물과 장소 칸(인물, 장소, 관계, 바뀐 기록)을 연다. 처음에는 닫혀 있고, 화면을 다시 올리면 다시 닫힌다. */
async function openSide() {
  const open = () => frameEval(`document.querySelector('[data-side-toggle]')?.getAttribute('aria-pressed') === 'true'`);
  if (await open()) return;
  await click('[data-side-toggle]');
  await waitFor(open, '인물과 장소 칸');
}
const type = (text) => send('Input.insertText', { text });
async function press(key) {
  const code = { Enter: 13, Escape: 27, ArrowDown: 40, Tab: 9 }[key];
  const common = { key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code };
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...common });
  if (key === 'Enter') await send('Input.dispatchKeyEvent', { type: 'char', text: '\r', ...common });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...common });
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(r.data, 'base64'));
}
async function drag(from, to, steps = 8) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1 });
  for (let i = 1; i <= steps; i += 1) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps, button: 'left', buttons: 1 });
    await sleep(15);
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1 });
}

const bodyOf = async (key) => {
  const c = await concept(key);
  return c.withOthers ?? c.body;
};
const scenes = async () => (await bodyOf()).scenes;
const lineTexts = async () => {
  const b = await bodyOf();
  return [...b.facts, ...b.scenes].flatMap((r) => r.lines.map((l) => l.display));
};

/** 앞 조작의 저장과 다시 그리기가 끝나기를 기다린다. 그전에는 버튼의 위치가 움직인다. */
const settled = () => waitFor(() => frameEval(`!committing && !inflight && !queued && !editor`), '화면이 가라앉기');

async function step(name, fn) {
  try {
    await settled();
    await fn();
    results.push(`통과  ${name}`);
    console.log(`통과  ${name}`);
  } catch (e) {
    exitCode = 1;
    const shown = await frameEval(`document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent`).catch(() => '');
    const status = await hostEval(`document.getElementById('status').textContent`).catch(() => '');
    results.push(`실패  ${name}: ${e.message}`);
    console.log(`실패  ${name}: ${e.message}${shown ? ` [화면의 알림: ${shown}]` : ''}${status ? ` [상태 줄: ${status}]` : ''}`);
    await shot(`실패-${results.length}`).catch(() => {});
  }
}

try {
  // 새 작업은 사람만 만든다(032 2.4절 5번). 사람 키로 바로 만든다
  const made = await (await fetch(`${U}/api/documents`, { method: 'POST', headers: H(keys.human), body: JSON.stringify({ title: '겨울 이야기', plugin: 'aic.story' }) })).json();
  doc = made.documentId;
  assert.ok(doc, `작업을 만들지 못했다: ${JSON.stringify(made)}`);
  const seed = await aiOp([
    { op: 'node.add', as: '$철수', input: { name: '철수', kind: '인물' } },
    { op: 'node.add', as: '$영희', input: { name: '영희', kind: '인물' } },
    { op: 'row.add', as: '$f1', input: { list: 'fact', lines: ['[철수]($철수)는 다리를 전다'] } },
    { op: 'row.add', as: '$s1', input: { list: 'scene', lines: ['[철수]($철수)가 기다린다'] } },
    { op: 'row.add', as: '$s2', input: { list: 'scene', lines: ['[영희]($영희)가 온다'] } },
    { op: 'row.add', as: '$s3', input: { list: 'scene', lines: ['둘이 걷는다'] } },
  ]);
  const ids = seed.ids;

  await send('Page.navigate', { url: `${U}/#key=${keys.human}` });
  await waitFor(() => frameSession, '플러그인 화면');
  // 처음에는 장면 탭이다. 사실 한 줄은 사실 탭에 있다
  await waitFor(() => frameEval(`document.querySelectorAll('[data-row]').length === 3`), '첫 그림');
  await shot('01-처음');

  await step('AI 의 변경에 표시가 붙는다', async () => {
    assert.ok(await frameEval(`document.querySelectorAll('.m-add').length >= 3`), '장면 세 줄');
    // 새로 생김은 바탕을 칠하지 않고 --add 색(보라) 테두리를 두른다(rawdev 2026-12-08). 줄은 왼쪽 3px 선에 위, 오른쪽, 아래 안쪽 2px 다
    const added = await frameEval(`(() => {
      const hex = getComputedStyle(document.documentElement).getPropertyValue('--add').trim();
      const add = 'rgb(' + [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ') + ')';
      const s = getComputedStyle(document.querySelector('.row.m-add'));
      return { add, bg: s.backgroundColor, left: s.borderLeftColor, shadow: s.boxShadow };
    })()`);
    assert.equal(added.bg, 'rgba(0, 0, 0, 0)', '새로 생긴 줄은 바탕을 칠하지 않는다');
    assert.equal(added.left, added.add);
    assert.equal(added.shadow, `${added.add} 0px 2px 0px 0px inset, ${added.add} -2px 0px 0px 0px inset, ${added.add} 0px -2px 0px 0px inset`);
    await showTab('fact');
    assert.ok(await frameEval(`document.querySelectorAll('.m-add').length >= 1`), '사실 한 줄');
  });

  await step('줄을 눌러 고치고 Enter 로 저장한다. AI 의 표시가 확정되어 사라진다', async () => {
    await showTab('fact');
    await openRowOf('다리를 전다');
    await click('.line-text', '다리를 전다');
    await waitFor(() => frameEval(`!!document.querySelector('[data-editor]')`), '고치는 칸');
    assert.equal(await frameEval(`document.querySelector('[data-editor]').value`), '[철수]는 다리를 전다');
    await frameEval(`(() => { const t = document.querySelector('[data-editor]'); t.setSelectionRange(t.value.length, t.value.length); })()`);
    await type(', 어릴 때 다쳤다');
    await press('Enter');
    await waitFor(async () => (await lineTexts()).includes('철수는 다리를 전다, 어릴 때 다쳤다'), '저장');
    await waitFor(() => frameEval(`document.querySelectorAll('.m-add').length === 0 && !document.querySelector('[data-editor]')`), '표시 사라짐');
    // 장면 탭의 표시도 함께 사라졌다
    await showTab('scene');
    await waitFor(() => frameEval(`document.querySelectorAll('[data-row]').length === 3 && document.querySelectorAll('.m-add').length === 0`), '장면 탭의 표시 사라짐');
    const c = await concept();
    assert.equal(c.othersPending.length, 0);
    assert.equal(c.myPending.length, 1);
  });

  await step('Esc 는 저장하지 않는다', async () => {
    const before = await lineTexts();
    await showTab('scene');
    await openRowOf('둘이 걷는다');
    await click('.line-text', '둘이 걷는다');
    await waitFor(() => frameEval(`!!document.querySelector('[data-editor]')`), '고치는 칸');
    await type('쓰다 만 글');
    await press('Escape');
    await waitFor(() => frameEval(`!document.querySelector('[data-editor]')`), '닫힘');
    assert.deepEqual(await lineTexts(), before);
  });

  await step('[ 를 치면 이름을 고를 수 있고, 표시로 이어진다', async () => {
    await showTab('scene');
    await openRowOf('둘이 걷는다');
    await click('.line-text', '둘이 걷는다');
    await waitFor(() => frameEval(`!!document.querySelector('[data-editor]')`), '고치는 칸');
    await frameEval(`(() => { const t = document.querySelector('[data-editor]'); t.setSelectionRange(0, t.value.length); })()`);
    await type('[영');
    await waitFor(() => frameEval(`(() => { const s = document.querySelector('.suggest'); return s && !s.hidden && s.textContent.includes('영희'); })()`), '이름 목록');
    await shot('02-이름-고르기');
    await press('Enter');
    assert.equal(await frameEval(`document.querySelector('[data-editor]').value`), '[영희]');
    await type('가 걷는다');
    await press('Enter');
    await waitFor(async () => (await lineTexts()).includes('영희가 걷는다'), '저장');
    const b = await bodyOf();
    const line = b.scenes[2].lines[0];
    assert.deepEqual(line.text[0], { node: ids.$영희 });
  });

  await step('없는 이름을 쓰면 물어보고, 인물로 만든다', async () => {
    await showTab('fact');
    await click('.btn', '+ 사실');
    await waitFor(() => frameEval(`!!document.querySelector('[data-editor]')`), '고치는 칸');
    await type('[민수]는 영희의 동생이다');
    await press('Enter');
    await waitFor(() => frameEval(`!!document.querySelector('.ask')`), '묻는 칸');
    await shot('03-없는-이름');
    await click('.ask .btn', '인물로 만들기');
    await waitFor(async () => (await bodyOf()).nodes.some((n) => n.name === '민수'), '민수');
    const b = await bodyOf();
    const minsu = b.nodes.find((n) => n.name === '민수');
    // [인물로 만들기] 가 쓰는 갈래는 영어 낱말이다(aic.story 0.4.3 부터 화면이 만드는 갈래는 character, place)
    assert.equal(minsu.kind, 'character');
    assert.ok(JSON.stringify(b.facts).includes(`"node":"${minsu.id}"`));
    await waitFor(() => frameEval(`!document.querySelector('[data-editor]')`), '닫힘');
  });

  await step('장면을 더하고 제목을 단다', async () => {
    await showTab('scene');
    await click('.btn', '+ 장면');
    await waitFor(() => frameEval(`!!document.querySelector('[data-editor]')`), '고치는 칸');
    await type('눈이 내린다');
    await press('Enter');
    await waitFor(async () => (await scenes()).length === 4, '새 장면');
    await waitFor(() => frameEval(`!document.querySelector('[data-editor]')`), '닫힘');
    await openRowById((await scenes())[3].id);
    const p = await locate(`[data-row="${(await scenes())[3].id}"] .tools button[title="제목 고치기"]`);
    await clickAt(p.x, p.y);
    await waitFor(() => frameEval(`!!document.querySelector('[data-editor]')`), '제목 칸');
    await type('첫눈');
    await press('Enter');
    await waitFor(async () => (await scenes())[3].title === '첫눈', '제목');
  });

  await step('위아래 버튼으로 순서를 바꾼다', async () => {
    const before = (await scenes()).map((s) => s.id);
    await showTab('scene');
    await openRowById(before[0]);
    const p = await locate(`[data-row="${before[0]}"] .tools button[title="아래로"]`);
    await clickAt(p.x, p.y);
    await waitFor(async () => (await scenes())[0].id === before[1], '옮김');
    assert.equal((await scenes())[1].id, before[0]);
  });

  await step('장면을 끌어서 순서를 바꾼다', async () => {
    await showTab('scene');
    await send('Input.setInterceptDrags', { enabled: true });
    const order = (await scenes()).map((s) => s.id);
    const grip = await locate(`[data-row="${order[3]}"] .grip`);
    const target = await locate(`[data-row="${order[0]}"]`);
    const toPoint = { x: target.x, y: target.top + 3 };
    const dragStarted = new Promise((resolve) => {
      const prev = ws.onmessage;
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.method === 'Input.dragIntercepted') {
          ws.onmessage = prev;
          resolve(m.params.data);
        }
        prev(e);
      };
    });
    await drag(grip, { x: grip.x, y: grip.y - 30 }, 4);
    const data = await Promise.race([dragStarted, sleep(3000).then(() => null)]);
    assert.ok(data, '끌기가 시작되지 않았다');
    await send('Input.dispatchDragEvent', { type: 'dragEnter', ...toPoint, data });
    await send('Input.dispatchDragEvent', { type: 'dragOver', ...toPoint, data });
    await send('Input.dispatchDragEvent', { type: 'drop', ...toPoint, data });
    await send('Input.setInterceptDrags', { enabled: false });
    await waitFor(async () => (await scenes())[0].id === order[3], '끌어 옮김');
    assert.deepEqual((await scenes()).map((s) => s.id), [order[3], order[0], order[1], order[2]]);
  });

  await step('고치는 동안 AI 변경이 와도 글과 커서가 남고, 편집이 출발한 기준으로 저장한다', async () => {
    const target = (await bodyOf()).scenes[1];
    const lineText = target.lines[0].display;
    // AI 가 더한 인물은 왼쪽의 인물과 장소 칸에 보인다
    await openSide();
    await showTab('scene');
    await openRowOf(lineText);
    await click('.line-text', lineText);
    await waitFor(() => frameEval(`!!document.querySelector('[data-editor]')`), '고치는 칸');
    await frameEval(`(() => { const t = document.querySelector('[data-editor]'); t.setSelectionRange(0, 0); })()`);
    await type('앞글 ');
    const started = (await concept()).base;
    const a = await aiOp([{ op: 'node.add', input: { name: '끼어든 인물', kind: '인물' } }]);
    await waitFor(() => frameEval(`document.body.textContent.includes('끼어든 인물')`), 'AI 변경이 보임');
    assert.equal(await frameEval(`document.querySelector('[data-editor]').value.startsWith('앞글 ')`), true);
    assert.equal(await frameEval(`document.activeElement === document.querySelector('[data-editor]')`), true);
    await type('또 ');
    await press('Enter');
    await waitFor(async () => (await lineTexts()).some((t) => t.startsWith('앞글 또 ')), '저장');
    // 편집이 출발한 기준이므로, 그 뒤에 온 AI 변경은 아직 확정되지 않았다
    const c = await concept();
    assert.ok(c.othersPending.some((p) => p.revision === a.revision), `${started}: ${JSON.stringify(c.othersPending.map((p) => p.revision))}`);
    assert.ok(await waitFor(() => frameEval(`document.querySelectorAll('.m-add').length >= 1`), '표시가 남음'));
  });

  await step('한글을 조합하는 동안 AI 변경이 와도 조합이 끊기지 않는다', async () => {
    await openSide();
    await showTab('fact');
    await click('.btn', '+ 사실');
    await waitFor(() => frameEval(`!!document.querySelector('[data-editor]')`), '고치는 칸');
    await send('Input.imeSetComposition', { text: '가', selectionStart: 1, selectionEnd: 1 });
    await aiOp([{ op: 'node.add', input: { name: '조합 중의 인물', kind: '인물' } }]);
    await sleep(500);
    assert.equal(await frameEval(`document.body.textContent.includes('조합 중의 인물')`), false, '조합 중에는 다시 그리지 않는다');
    await send('Input.imeSetComposition', { text: '값', selectionStart: 1, selectionEnd: 1 });
    await type('값');
    await waitFor(() => frameEval(`document.body.textContent.includes('조합 중의 인물')`), '조합 뒤에 그림');
    assert.equal(await frameEval(`document.querySelector('[data-editor]').value`), '값');
    await type(' 이야기');
    await press('Enter');
    await waitFor(async () => (await lineTexts()).includes('값 이야기'), '저장');
  });

  await step('인물을 더하고 고치고, 관계를 잇는다', async () => {
    await openSide();
    await click('.btn', '+ 더하기');
    await waitFor(() => frameEval(`!!document.querySelector('[data-form-field="name"]')`), '입력 칸');
    await click('[data-form-field="name"]');
    await type('순희');
    await click('[data-form-field="note"]');
    await type('영희의 친구');
    await click('.form .btn', '저장');
    await waitFor(async () => (await bodyOf()).nodes.some((n) => n.name === '순희' && n.note === '영희의 친구'), '순희');
    // 코어에 저장된 것과 플러그인 화면이 새 개념을 받은 것은 따로다. 화면이 아직 받기 전에 [+ 잇기] 를 누르면 고르는 목록에
    // 순희가 없어 그 값을 넣을 수 없고, 빈 값으로 보낸 잇기는 거절되어 칸이 열린 채 남는다(드물게 난 관계 단계 실패의 원인).
    await settled();
    await waitFor(() => frameEval(`(concept.withOthers ?? concept.body).nodes.some((n) => n.name === '순희')`), '화면의 순희');
    await click('.btn', '+ 잇기');
    await waitFor(() => frameEval(`!!document.querySelector('[data-form-field="a"]')`), '잇기 칸');
    const nodes = (await bodyOf()).nodes;
    const b = nodes.find((n) => n.name === '순희').id;
    const a = nodes.find((n) => n.name === '영희').id;
    await frameEval(`(() => { for (const [k, v] of [['a', ${JSON.stringify(a)}], ['b', ${JSON.stringify(b)}]]) { const s = document.querySelector('[data-form-field="' + k + '"]'); s.value = v; s.dispatchEvent(new Event('change')); } })()`);
    assert.deepEqual(JSON.parse(await frameEval('JSON.stringify([editor.a, editor.b])')), [a, b], '잇기 칸의 두 값');
    await click('[data-form-field="name"]');
    await frameEval(`document.querySelector('[data-form-field="name"]').select()`);
    await type('어릴 적 친구');
    await click('.form .btn', '잇기');
    await waitFor(async () => (await bodyOf()).relations.some((r) => r.name === '어릴 적 친구' && r.a === a && r.b === b), '관계');
  });

  // 메모함은 호스트 화면의 칸이고, 스티커는 그 메모를 플러그인 화면에 붙인 것이다(029 7절)
  const memosOf = async () => (await (await fetch(`${U}/api/documents/${doc}/memos`, { headers: H(keys.human) })).json()).memos;
  const stickersOf = async () => (await bodyOf()).stickers;

  await step('+ 메모로 메모를 쓰면 메모함에 들고 스티커로 붙는다. 끌어서 줄에 붙이고, 옮기고, 작업 영역에 놓는다', async () => {
    await click('.btn', '+ 메모');
    await waitFor(() => frameEval(`!!document.querySelector('[data-editor]')`), '메모 칸');
    await type('영희가 늦는 이유를 못 정했다');
    await press('Enter');
    await waitFor(async () => (await stickersOf()).length === 1, '스티커');
    await waitFor(() => frameEval(`!document.querySelector('[data-editor]')`), '닫힘');
    const memos = await memosOf();
    assert.equal(memos.length, 1);
    assert.equal(memos[0].display, '영희가 늦는 이유를 못 정했다');
    const st = (await stickersOf())[0];
    assert.equal(st.memo, memos[0].id);
    assert.equal(st.target, null);
    await waitFor(() => frameEval(`document.querySelector('[data-memo="${st.id}"] .memo-text')?.textContent.includes('늦는 이유')`), '스티커의 글');
    await waitFor(() => hostEval(`document.querySelector('#memos .memo-item')?.textContent.includes('늦는 이유')`), '메모함의 글');
    const scene = (await scenes())[0];
    // 글 줄은 펼친 줄에만 보인다
    await showTab('scene');
    await openRowById(scene.id);
    await settled();
    await sleep(100);
    const bar = await locate(`[data-memo="${st.id}"] .memo-bar .where`);
    const line = await locate(`[data-row="${scene.id}"] .line`);
    await drag(bar, { x: line.x, y: line.y });
    await waitFor(async () => (await stickersOf())[0].target === scene.lines[0].id, '줄에 붙음');
    assert.equal((await stickersOf())[0].basis, 'target');
    assert.deepEqual((await stickersOf())[0].pos, [1, 0], '그 옆의 기본 위치로 간다');
    await settled();
    const beside = await frameEval(`(() => { const m = document.querySelector('[data-memo]').getBoundingClientRect(); const r = document.querySelector('[data-row="${scene.id}"]').getBoundingClientRect(); return m.left >= r.right - 1; })()`);
    assert.equal(beside, true, '스티커가 줄을 가리지 않는다');
    await shot('04-스티커-붙음');

    // 붙은 스티커를 옮기면 위치만 바뀌고 대상은 그대로다
    await sleep(100);
    const again = await locate(`[data-memo="${st.id}"] .memo-bar .where`);
    const before = (await stickersOf())[0].pos;
    const scene2Line = await locate(`[data-row="${scene.id}"] .line`);
    await drag(again, { x: scene2Line.x + 5, y: scene2Line.y + 4 });
    await waitFor(async () => JSON.stringify((await stickersOf())[0].pos) !== JSON.stringify(before), '위치 바뀜');
    assert.equal((await stickersOf())[0].target, scene.lines[0].id);

    // 빈 곳에 놓으면 작업 영역에 놓인다. 위치는 작업 영역의 비율이다
    await sleep(100);
    const third = await locate(`[data-memo="${st.id}"] .memo-bar .where`);
    const off = await frameOffset();
    // 작업 영역(#stage) 안의 빈 곳(줄 목록의 오른쪽 아래)에 놓는다. 줄을 접어 보이므로 작업 영역은 화면 아래까지 닿지 않는다
    const stageBox = await frameEval(`(() => { const b = document.getElementById('stage').getBoundingClientRect(); return { left: b.left, top: b.top, width: b.width, height: b.height }; })()`);
    const empty = { x: off.x + stageBox.left + stageBox.width * 0.9, y: off.y + stageBox.top + stageBox.height * 0.8 };
    assert.equal(await frameEval(`!document.elementFromPoint(${empty.x - off.x}, ${empty.y - off.y})?.closest('[data-target]')`), true, '놓을 곳이 비어 있다');
    await drag(third, empty);
    await waitFor(async () => (await stickersOf())[0].target === null, '작업 영역');
    const m = (await stickersOf())[0];
    assert.equal(m.basis, 'canvas');
    assert.ok(m.pos[0] > 0 && m.pos[0] <= 1 && m.pos[1] > 0 && m.pos[1] <= 1, JSON.stringify(m.pos));
  });

  await step('메모함 칸에서 메모를 고치면 스티커의 글도 바뀐다', async () => {
    await openMemoItem();
    await hostClick('#memos .memo-item .btn', '고치기');
    await waitFor(() => hostEval(`!!document.querySelector('#memos textarea')`), '고치는 칸');
    await hostEval(`(() => { const t = document.querySelector('#memos textarea'); t.focus(); t.select(); })()`);
    await type(`[영희](${ids.$영희})의 사정을 정해야 한다`);
    await hostClick('#memos .btn', '저장');
    await waitFor(async () => (await memosOf())[0].display === '영희의 사정을 정해야 한다', '메모 글');
    await waitFor(() => frameEval(`document.querySelector('[data-memo] .memo-text')?.textContent.includes('영희의 사정')`), '스티커의 글');
    await waitFor(() => hostEval(`document.querySelector('#memos .memo-item')?.textContent.includes('스티커 1개')`), '스티커 수');
  });

  /** 사람 쪽을 골라 부딪힘을 풀어 둔다. 뒤 단계가 깨끗한 상태에서 시작하게 한다. */
  async function resolveMine(record) {
    const c = await concept();
    const conflict = c.conflicts.find((x) => x.record === record);
    assert.ok(conflict, `${record} 의 부딪힘이 없다: ${JSON.stringify(c.conflicts.map((x) => x.record))}`);
    const r = await (await fetch(`${U}/api/documents/${doc}/operations`, { method: 'POST', headers: H(keys.human), body: JSON.stringify({ requestId: `h-${(reqNo += 1)}`, base: c.base, steps: [], resolves: [conflict.id], take: 'mine' }) })).json();
    assert.equal(r.ok, true, JSON.stringify(r));
  }

  await step('메모함의 고치는 칸은 연 때의 기준으로 보내므로, 그사이 AI 가 고친 것을 덮지 않고 부딪힘으로 남긴다', async () => {
    const memo = (await memosOf())[0];
    await openMemoItem();
    await hostClick('#memos .memo-item .btn', '고치기');
    await waitFor(() => hostEval(`!!document.querySelector('#memos textarea')`), '고치는 칸');
    await aiOp([{ op: 'core.memo.update', input: { memo: memo.id, text: 'AI 가 그사이 고침' } }]);
    await waitFor(async () => (await memosOf())[0].display === 'AI 가 그사이 고침', 'AI 변경');
    await sleep(400);
    await hostEval(`(() => { const t = document.querySelector('#memos textarea'); t.focus(); t.select(); })()`);
    await type('사람이 고친 메모');
    await hostClick('#memos .btn', '저장');
    await waitFor(() => hostEval(`!document.querySelector('#memos textarea')`), '저장');
    await aiOp([{ op: 'node.add', input: { name: '합치는 요청', kind: '인물' } }]);
    await resolveMine(memo.id);
    await waitFor(async () => (await memosOf())[0].display === '사람이 고친 메모', '사람 것으로 풂');
  });

  await step('스티커를 떼어도 메모는 메모함에 남고, + 스티커로 다시 붙인다', async () => {
    const st = (await stickersOf())[0];
    await click(`[data-memo="${st.id}"] .memo-bar .icon`, '떼기');
    await waitFor(async () => (await stickersOf()).length === 0, '뗌');
    assert.equal((await memosOf()).length, 1, '메모는 남는다');
    const scene = (await scenes())[0];
    await showTab('scene');
    await openRowById(scene.id);
    await click(`[data-row="${scene.id}"] .tools button[title="메모함의 메모를 이 줄에 붙이기"]`);
    await waitFor(() => frameEval(`!!document.querySelector('select[aria-label="붙일 메모"]')`), '메모 고르기');
    const memo = (await memosOf())[0];
    await frameEval(`(() => { const s = document.querySelector('select[aria-label="붙일 메모"]'); s.value = ${JSON.stringify(memo.id)}; s.dispatchEvent(new Event('change')); })()`);
    await waitFor(async () => (await stickersOf()).length === 1 && (await stickersOf())[0].target === scene.id, '다시 붙음');
  });

  await step('스티커가 있는 메모를 메모함에서 지우면 경고창이 뜨고, 확인하면 메모만 지워져 스티커가 보이지 않는다', async () => {
    const st = (await stickersOf())[0];
    await openMemoItem();
    await hostClick('#memos .memo-item .btn', '지우기');
    await waitFor(() => hostEval(`!document.getElementById('dialog').hidden`), '경고창');
    assert.ok(await hostEval(`document.getElementById('dialogList').textContent.includes(${JSON.stringify(st.id)})`), '경고에 스티커 목록이 있다');
    await shot('05-메모-지우기-경고');
    await hostClick('#dialogOk');
    await waitFor(async () => (await memosOf()).length === 0, '메모 지워짐');
    assert.equal((await stickersOf()).length, 1, '스티커 record 는 남는다');
    await waitFor(() => frameEval(`document.querySelectorAll('[data-memo]').length === 0`), '스티커가 보이지 않음');
    await waitFor(() => hostEval(`document.querySelector('#memos .empty') !== null`), '빈 메모함');
  });

  await step('작업 의도를 적는다', async () => {
    await openSidePanel('memo');
    await hostClick('#intent .btn', '작업 의도 적기');
    await waitFor(() => hostEval(`!!document.querySelector('#intent textarea')`), '의도 칸');
    await hostEval(`document.querySelector('#intent textarea').focus()`);
    await type('두 아이가 서로를 기다리는 이야기');
    await hostClick('#intent .btn', '저장');
    await waitFor(() => hostEval(`document.querySelector('#intent .intent-text')?.textContent === '두 아이가 서로를 기다리는 이야기'`), '의도');
    // 사람 참여자의 기본 이름은 새 DB 부터 Person 이다(999 4.2절). 이름은 데이터라 화면의 언어로 바꾸지 않는다
    assert.match(await hostEval(`document.querySelector('#intent .meta').textContent`), /Person/);
    // 고치는 칸을 연 뒤 AI 가 의도를 바꾸면, 사람의 저장은 부딪힘으로 남는다
    await hostClick('#intent .btn', '고치기');
    await waitFor(() => hostEval(`!!document.querySelector('#intent textarea')`), '의도 칸');
    await aiOp([{ op: 'core.intent.set', input: { text: 'AI 가 그사이 적은 의도' } }]);
    await sleep(400);
    await hostEval(`(() => { const t = document.querySelector('#intent textarea'); t.focus(); t.select(); })()`);
    await type('사람이 고친 의도');
    await hostClick('#intent .btn', '저장');
    await waitFor(() => hostEval(`!document.querySelector('#intent textarea')`), '저장');
    await aiOp([{ op: 'node.add', input: { name: '의도 합치는 요청', kind: '인물' } }]);
    await resolveMine('intent1');
    await waitFor(() => hostEval(`document.querySelector('#intent .intent-text')?.textContent === '사람이 고친 의도'`), '사람 것으로 풂');
  });

  // 작업 개요(draft_work_reading_note.md 8절). AI 가 다음 대화의 AI 에게 남긴 글이라 작업 의도 아래에 접어 두고, 사람은 펼쳐 보고 고친다
  await step('작업 개요는 작업 의도 아래 접힌 칸으로 보이고, 제목 줄에 쓴 참여자와 revision 과 그 뒤의 변경 수가 있으며, 고칠 수 있다', async () => {
    await openSidePanel('memo');
    assert.equal(await hostEval(`document.getElementById('briefSection').hidden`), true, '작업 개요가 없으면 칸이 없다');
    await aiOp([{ op: 'core.brief.set', input: { text: 'AI 가 남긴 작업 개요' } }]);
    await waitFor(() => hostEval(`!document.getElementById('briefSection').hidden`), '작업 개요 칸');
    assert.equal(await hostEval(`document.getElementById('briefBox').open`), false, '처음에는 접혀 있다');
    assert.match(await hostEval(`document.getElementById('briefHead').textContent`), /^작업 개요 마지막 편집: AI, h\d+, 그 뒤 변경 0개$/);
    await shot('09a-작업-개요-접힘');
    await hostClick('#briefHead');
    await waitFor(() => hostEval(`document.getElementById('briefBox').open`), '펼침');
    assert.equal(await hostEval(`document.querySelector('#brief .intent-text').textContent`), 'AI 가 남긴 작업 개요');
    await hostClick('#brief .btn', '고치기');
    await waitFor(() => hostEval(`!!document.querySelector('#brief textarea')`), '작업 개요 칸');
    await hostEval(`(() => { const t = document.querySelector('#brief textarea'); t.focus(); t.select(); })()`);
    await type('사람이 고친 작업 개요');
    await hostClick('#brief .btn', '저장');
    await waitFor(() => hostEval(`document.querySelector('#brief .intent-text')?.textContent === '사람이 고친 작업 개요'`), '고친 작업 개요');
    assert.match(await hostEval(`document.getElementById('briefHead').textContent`), /마지막 편집: Person, h\d+/);
    await shot('09b-작업-개요-고침');
  });

  // 3단계: 결과물 탭(030 7절). AI 의 생성은 MCP 로 한다.
  await step('결과물이 들어오면 결과물 탭에 새것 표시가 붙고, 장면을 누르면 스토리 화면의 그 줄이 강조된다', async () => {
    const ids = (await scenes()).slice(0, 2).map((x) => x.id);
    const base = (await concept(keys.ai)).base;
    const begun = await mcp('begin_generation', { document: doc, request_id: `gen-${(reqNo += 1)}`, base_revision: base, scope: ids });
    const gen = JSON.parse(begun.slice(0, begun.indexOf('\n\nMaterial text\n'))).generation;
    const fin = JSON.parse(await mcp('finish_generation', { document: doc, generation: gen, body: `<<${ids[0]}>>\n영희가 눈 속에서 역에 닿았다.\n\n<<${ids[1]}>>\n철수는 오래 기다렸다.` }));
    assert.equal(fin.ok, true, JSON.stringify(fin));
    await waitFor(() => hostEval(`!document.getElementById('artifactBadge').hidden`), '새것 표시');
    await openSidePanel('artifact');
    await waitFor(() => hostEval(`document.querySelectorAll('#artifactBody .scene-text').length === 2`), '결과물 본문');
    assert.match(await hostEval(`document.getElementById('artifactHint').textContent`), /끌어 고르면/);
    assert.equal(await hostEval(`document.getElementById('artifactBadge').hidden`), true);
    assert.equal(await hostEval(`document.getElementById('artifactHead').textContent.includes('null')`), false);
    await hostClick('#artifactBody .scene-text', '철수는');
    await waitFor(() => frameEval(`document.querySelector('[data-row="${ids[1]}"]')?.classList.contains('focus')`), '장면 강조');
    assert.equal(await frameEval(`document.querySelector('[data-row="${ids[0]}"]').classList.contains('focus')`), false);
    await shot('10-결과물-탭');
  });

  await step('결과물에서 두 장면에 걸쳐 끌어 고르고 말을 남기면 read_selection 이 같은 글과 말을 돌려준다', async () => {
    const ids = (await scenes()).slice(0, 2).map((x) => x.id);
    const from = await hostEval(`(() => { const r = document.querySelectorAll('#artifactBody .scene-text')[0].getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; })()`);
    const to = await hostEval(`(() => { const r = document.querySelectorAll('#artifactBody .scene-text')[1].getBoundingClientRect(); return { x: r.left + 60, y: r.top + r.height / 2 }; })()`);
    await drag(from, to, 10);
    await waitFor(() => hostEval(`!document.getElementById('selectionBox').hidden`), '선택 칸');
    const quote = await hostEval(`document.querySelector('#selectionBox .quote').textContent`);
    assert.match(quote, /역에 닿았다/);
    assert.match(quote, /철수/);
    await waitFor(() => frameEval(`${JSON.stringify(ids)}.every((id) => document.querySelector('[data-row="' + id + '"]').classList.contains('focus'))`), '두 장면 강조');
    await hostClick('#selectionBox input');
    await type('여기서 영희는 망설인다');
    await hostClick('#selectionBox .btn', '선택으로 남기기');
    await waitFor(() => hostEval(`document.querySelector('#currentSelection .box')?.textContent.includes('망설인다')`), '지금 선택');
    const read = await mcp('read_selection', { document: doc });
    assert.match(read, /여기서 영희는 망설인다/);
    assert.match(read, /역에 닿았다/);
    assert.ok(ids.every((id) => read.includes(id)), read);
    await shot('11-결과물-선택');
    await hostClick('#currentSelection .btn', '선택 지우기');
    await waitFor(() => hostEval(`!document.querySelector('#currentSelection .box')`), '선택 지움');
    assert.match(await mcp('read_selection', { document: doc }), /Current selection: none/);
    await openSidePanel('memo');
  });

  await step('결과물 탭을 연 채 개념을 고치면 글과 고른 범위는 그대로이고 그 뒤 바뀐 것만 새로 맞는다. 탭을 닫았다 열어도 맞는다', async () => {
    const changed = `document.querySelector('#artifactHead').textContent`;
    await openSidePanel('artifact');
    await waitFor(async () => /그 뒤 바뀐 것: 없음/.test(await hostEval(changed)), '바뀐 것 없음');
    const before = await hostEval(`document.getElementById('artifactBody').textContent`);
    await hostEval(`(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('#artifactBody .scene-text')); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()`);
    const first = (await concept(keys.human)).body.scenes[0];
    const line = first.lines.find((l) => l.display !== '');
    // 글 줄은 조각 목록으로 온다. 이름 표시는 [이름](id) 로 되돌려 보낸다
    const marked = (Array.isArray(line.text) ? line.text : [line.text]).map((x) => (typeof x === 'string' ? x : `[${x.text}](${x.ref})`)).join('');
    await humanOp([{ op: 'line.update', input: { line: line.id, text: `${marked} 고침` } }]);
    await waitFor(async () => (await hostEval(changed)).includes(`${first.label} 바뀜`), '장면 바뀜');
    assert.equal(await hostEval(`document.getElementById('artifactBody').textContent`), before);
    assert.equal(await hostEval(`getSelection().toString().length > 0 && document.getElementById('artifactBody').contains(getSelection().anchorNode)`), true, '고른 범위가 남는다');
    await humanOp([{ op: 'line.update', input: { line: line.id, text: marked } }]);
    await waitFor(async () => /그 뒤 바뀐 것: 없음/.test(await hostEval(changed)), '되돌리면 없음');
    // 탭을 닫은 사이 의도를 바꾸면, 다시 열 때 재료가 바뀐 것으로 나온다. 같은 글로 되돌리면 다시 없음이다
    await openSidePanel('memo');
    const intent = (await (await fetch(`${U}/api/documents/${doc}/memos`, { headers: H(keys.human) })).json()).intent.text;
    await humanOp([{ op: 'core.intent.set', input: { text: '잠깐 바꾼 의도' } }]);
    await waitFor(() => hostEval(`document.querySelector('#intent .intent-text')?.textContent === '잠깐 바꾼 의도'`), '의도 바뀜');
    await openSidePanel('artifact');
    await waitFor(async () => /재료\(인물, 사실, 의도, 메모\) 바뀜/.test(await hostEval(changed)), '재료 바뀜');
    await humanOp([{ op: 'core.intent.set', input: { text: intent } }]);
    await waitFor(async () => /그 뒤 바뀐 것: 없음/.test(await hostEval(changed)), '의도를 되돌리면 없음');
    assert.equal(await hostEval(`document.getElementById('artifactBody').textContent`), before);
    await hostEval(`getSelection().removeAllRanges()`);
    await openSidePanel('memo');
  });

  await step('요소의 경계로 잡힌 고른 범위도 장면 이름을 빼고 본문 위치로 옮긴다', async () => {
    await openSidePanel('artifact');
    const a = JSON.parse(await hostEval(`JSON.stringify((() => { const t = [...document.querySelectorAll('#artifactBody .scene-text')].map((e) => e.textContent); return t; })())`));
    // 경계 두 개로 범위를 만들어 mouseup 을 보내고, 고른 글 칸에 나온 글을 읽는다
    const pick = (sc, so, ec, eo) =>
      hostEval(`(() => {
        const body = document.getElementById('artifactBody');
        const blocks = body.querySelectorAll('.scene-block');
        const at = (c) => (c === 'body' ? body : c.startsWith('h3:') ? blocks[Number(c.slice(3))].querySelector('h3') : blocks[Number(c)]);
        const r = document.createRange();
        r.setStart(at(${JSON.stringify(sc)}), ${so});
        r.setEnd(at(${JSON.stringify(ec)}), ${eo});
        const s = getSelection(); s.removeAllRanges(); s.addRange(r);
        document.dispatchEvent(new MouseEvent('mouseup'));
        const q = document.getElementById('selectionBox').hidden ? null : document.querySelector('#selectionBox .quote').textContent;
        document.querySelector('#selectionBox .btn:not(.primary)')?.click();
        s.removeAllRanges();
        return q;
      })()`);
    const quote = (t) => `고른 글: "${t}"`;
    assert.equal(await pick('0', 0, '0', 2), quote(a[0]), '장면 덩이 전체(selectNodeContents)');
    assert.equal(await pick('0', 1, '0', 2), quote(a[0]), '본문 앞뒤 경계');
    assert.equal(await pick('body', 0, 'body', 2), quote(`${a[0]}\n\n${a[1]}`), '본문 칸 자식 경계, 두 장면');
    assert.equal(await pick('0', 0, '1', 1), quote(a[0]), '뒤 장면의 이름 앞에서 끝나면 앞 장면까지');
    assert.equal(await pick('0', 2, '1', 2), quote(a[1]), '앞 장면 글 뒤에서 시작하면 뒤 장면부터');
    assert.equal(await pick('h3:0', 0, 'h3:1', 1), quote(a[0]), '앞뒤 머리말 안의 경계');
    assert.equal(await pick('h3:0', 0, '0', 1), null, '머리말만 고르면 선택이 없다');
    await openSidePanel('memo');
  });

  await step('지우기는 두 번 눌러야 한다', async () => {
    const before = (await scenes()).length;
    const target = (await scenes()).at(-1);
    const sel = `[data-row="${target.id}"] .tools button[title="장면 지우기"]`;
    await showTab('scene');
    await openRowById(target.id);
    let p = await locate(sel);
    await clickAt(p.x, p.y);
    await waitFor(() => frameEval(`document.querySelector(${JSON.stringify(sel)}).textContent === '지울까요?'`), '한 번 더');
    assert.equal((await scenes()).length, before);
    p = await locate(sel);
    await clickAt(p.x, p.y);
    await waitFor(async () => (await scenes()).length === before - 1, '지움');
  });

  // 013 표 2단계의 끝 조건
  const conflictOn = async (text) => {
    await waitFor(async () => (await concept()).othersPending.length === 0 || true, '');
    const scene = (await scenes())[0];
    const line = scene.lines[0];
    const baseAi = (await concept(keys.ai)).base;
    // 사람이 본 뒤 AI 가 먼저 고치고, 사람은 AI 의 변경을 보기 전 기준으로 같은 줄을 고친다
    const humanBase = (await concept()).base;
    await aiOp([{ op: 'line.update', input: { line: line.id, text: `AI: ${text}` } }]);
    const h1 = await (await fetch(`${U}/api/documents/${doc}/operations`, { method: 'POST', headers: H(keys.human), body: JSON.stringify({ requestId: `h-${(reqNo += 1)}`, base: humanBase, steps: [{ op: 'line.update', input: { line: line.id, text: `사람: ${text}` } }] }) })).json();
    assert.equal(h1.ok, true, JSON.stringify(h1));
    const h2 = await (await fetch(`${U}/api/documents/${doc}/operations`, { method: 'POST', headers: H(keys.human), body: JSON.stringify({ requestId: `h-${(reqNo += 1)}`, base: (await concept()).base, steps: [{ op: 'node.add', input: { name: `다음 ${reqNo}` } }] }) })).json();
    assert.equal(h2.ok, true, JSON.stringify(h2));
    assert.equal(h2.conflicts.length, 1, JSON.stringify(h2));
    assert.ok(baseAi);
    // 부딪힌 줄은 펼친 채 보인다. 장면 탭에 있다
    await showTab('scene');
    await waitFor(() => frameEval(`!!document.querySelector('.conflict')`), '부딪힘 카드');
    return { line, id: h2.conflicts[0].id };
  };

  await step('같은 줄을 둘이 고치면 그 줄에 두 내용이 나란히 보이고, 내 것을 고를 수 있다', async () => {
    const { line } = await conflictOn('첫째');
    const sides = await frameEval(`[...document.querySelectorAll('.conflict .side')].map((s) => s.textContent)`);
    assert.ok(sides.some((s) => s.includes('사람: 첫째')) && sides.some((s) => s.includes('AI: 첫째')), JSON.stringify(sides));
    const inside = await frameEval(`!!document.querySelector('[data-row] .conflict')`);
    assert.equal(inside, true, '그 줄에 나타난다');
    await shot('05-부딪힘');
    await click('.conflict .btn', '내 것으로');
    await waitFor(async () => (await concept()).conflicts.length === 0, '풀림');
    const c = await concept();
    assert.equal(c.body.scenes[0].lines.find((l) => l.id === line.id).display, '사람: 첫째');
    await waitFor(() => frameEval(`!document.querySelector('.conflict')`), '카드 사라짐');
  });

  await step('AI 것을 고르면 내 변경이 철회된다', async () => {
    const { line } = await conflictOn('둘째');
    await click('.conflict .btn', 'AI 것으로');
    await waitFor(async () => (await concept()).conflicts.length === 0, '풀림');
    const c = await concept();
    assert.equal(c.body.scenes[0].lines.find((l) => l.id === line.id).display, 'AI: 둘째');
  });

  await step('둘을 합쳐 쓸 수 있다', async () => {
    const { line } = await conflictOn('셋째');
    await click('.conflict .btn', '둘을 합쳐 쓰기');
    await waitFor(() => frameEval(`!!document.querySelector('[data-editor]')`), '고치는 칸');
    await frameEval(`document.querySelector('[data-editor]').select()`);
    await type('합친 글');
    await press('Enter');
    await waitFor(async () => (await concept()).conflicts.length === 0, '풀림');
    const c = await concept();
    assert.equal(c.body.scenes[0].lines.find((l) => l.id === line.id).display, '합친 글');
    assert.ok((await (await fetch(`${U}/api/documents/${doc}/concept`, { headers: H(keys.ai) })).json()).conflicts.length === 0);
  });

  await step('인물을 누르면 나오는 줄이 강조된다', async () => {
    // 강조는 펼친 줄의 글 줄에 보인다. 철수가 나오는 장면을 펼치고 왼쪽 칸의 철수를 누른다
    await showTab('scene');
    await openRowOf('철수가 기다린다');
    await openSide();
    await click('.node-row button.node', '철수');
    await waitFor(() => frameEval(`document.querySelectorAll('.line.hit').length >= 1`), '강조');
    await shot('06-강조');
    // 그냥 다시 누르면 그 하나를 고른 채로 두고, Esc 가 비운다(novel.md 25절)
    await click('.node-row button.node', '철수');
    assert.equal(await frameEval(`document.querySelector('.node-row button.node.on')?.textContent`), '철수');
    // 여기서 press('Escape') 로 실제 키를 보내면 headless Edge 159 의 창이 닫혀 확인이 멈춘다(2026-12-24, 까닭은 모른다). 그래서 이벤트로 보낸다
    await frameEval(`document.activeElement?.blur(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true`);
    await waitFor(() => frameEval(`document.querySelectorAll('.hit').length === 0 && !document.querySelector('.node-row button.node.on')`), '해제');
  });

  // 장면 아래의 본문(docs/ko/plugins/novel.md 7절). 첫 장면에 문단을 쓰고 고치고, 접고, 이어 읽고, 강조하고, 스티커를 붙인다.
  const sceneBody = async (sid) => (await scenes()).find((x) => x.id === sid).body;
  const shownParas = (sid) => frameEval(`[...document.querySelectorAll('[data-body="${sid}"] [data-para]')].map((x) => x.dataset.para)`);
  let bodyScene;

  await step('AI 가 장면에 본문을 쓰면 장면 아래에 펼쳐져 표시와 함께 보이고, 사람이 문단을 눌러 고친다', async () => {
    bodyScene = (await scenes())[0].id;
    await hostEval(`post({ event: 'focus', targets: [] })`);
    // 본문은 펼친 줄 아래에 보인다
    await showTab('scene');
    await openRowById(bodyScene);
    await aiOp([
      { op: 'para.add', input: { scene: bodyScene, text: '역 앞에는 밤새 눈이 쌓였다.' } },
      { op: 'para.add', input: { scene: bodyScene, text: '기차는 아직 오지 않았다.' } },
    ]);
    const ids = (await sceneBody(bodyScene)).map((b) => b.id);
    await waitFor(async () => JSON.stringify(await shownParas(bodyScene)) === JSON.stringify(ids), 'AI 의 문단');
    assert.equal(await frameEval(`document.querySelectorAll('[data-body="${bodyScene}"] .para.m-add').length`), 2, 'AI 가 더한 문단에 표시가 붙는다');
    // 문단의 새로 생김 표시는 바탕 없이 네 쪽 2px 테두리다(rawdev 2026-12-08)
    const para = await frameEval(`(() => { const s = getComputedStyle(document.querySelector('[data-body="${bodyScene}"] .para.m-add')); return { bg: s.backgroundColor, shadow: s.boxShadow }; })()`);
    assert.equal(para.bg, 'rgba(0, 0, 0, 0)', '새로 생긴 문단은 바탕을 칠하지 않는다');
    assert.match(para.shadow, /^rgb\(\d+, \d+, \d+\) 0px 0px 0px 2px inset$/, para.shadow);
    await shot('20-본문-AI');
    await click(`[data-para="${ids[1]}"] .para-text`);
    await waitFor(() => frameEval(`!!document.querySelector('[data-editor="para-${ids[1]}"]')`), '문단 고치는 칸');
    await frameEval(`document.querySelector('[data-editor]').select()`);
    await type('기차는 한 시간 늦게 들어왔다.');
    await press('Enter');
    await waitFor(async () => (await sceneBody(bodyScene))[1].display === '기차는 한 시간 늦게 들어왔다.', '문단 고침');
    await settled();
    assert.deepEqual(await shownParas(bodyScene), ids, '고친 뒤에도 본문은 펼친 채다');
  });

  await step('본문을 접으면 문단 수와 첫 문단의 첫 줄만 보이고, + 문단 으로 더하고, 두 번 눌러 지운다', async () => {
    await openRowById(bodyScene);
    await click(`[data-body="${bodyScene}"] .body-toggle`);
    await waitFor(async () => (await shownParas(bodyScene)).length === 0, '접힘');
    const summary = await frameEval(`document.querySelector('[data-body="${bodyScene}"] .body-toggle').textContent`);
    assert.ok(summary.includes('본문 2개 문단') && summary.includes('역 앞에는 밤새 눈이 쌓였다.'), summary);
    await click(`[data-body="${bodyScene}"] .body-toggle`);
    await waitFor(async () => (await shownParas(bodyScene)).length === 2, '펼침');
    await click(`[data-body="${bodyScene}"] .body-add`, '+ 문단');
    await waitFor(() => frameEval(`!!document.querySelector('[data-editor="newpara-${bodyScene}"]')`), '새 문단 칸');
    await type('[철수]는 시계를 보았다.');
    await press('Enter');
    await waitFor(async () => (await sceneBody(bodyScene)).length === 3, '새 문단');
    const added = (await sceneBody(bodyScene))[2];
    assert.equal(added.display, '철수는 시계를 보았다.');
    assert.ok(added.text.some((x) => typeof x !== 'string' && x.node), '문단에도 인물 표시를 쓴다');
    await settled();
    await click(`[data-para="${added.id}"] .para-tools .icon`);
    await click(`[data-para="${added.id}"] .para-tools .icon`, '지울까요?');
    await waitFor(async () => (await sceneBody(bodyScene)).length === 2, '문단 지움');
  });

  await step('문단을 끌어서 순서를 바꾼다', async () => {
    await openRowById(bodyScene);
    await send('Input.setInterceptDrags', { enabled: true });
    const ids = (await sceneBody(bodyScene)).map((b) => b.id);
    const grip = await locate(`[data-para="${ids[1]}"] .grip`);
    const target = await locate(`[data-para="${ids[0]}"]`);
    const toPoint = { x: target.x, y: target.top + 3 };
    const dragStarted = new Promise((resolve) => {
      const prev = ws.onmessage;
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.method === 'Input.dragIntercepted') {
          ws.onmessage = prev;
          resolve(m.params.data);
        }
        prev(e);
      };
    });
    await drag(grip, { x: grip.x, y: grip.y - 20 }, 4);
    const data = await Promise.race([dragStarted, sleep(3000).then(() => null)]);
    assert.ok(data, '끌기가 시작되지 않았다');
    await send('Input.dispatchDragEvent', { type: 'dragEnter', ...toPoint, data });
    await send('Input.dispatchDragEvent', { type: 'dragOver', ...toPoint, data });
    await send('Input.dispatchDragEvent', { type: 'drop', ...toPoint, data });
    await send('Input.setInterceptDrags', { enabled: false });
    await waitFor(async () => JSON.stringify((await sceneBody(bodyScene)).map((b) => b.id)) === JSON.stringify([ids[1], ids[0]]), '문단 순서');
    assert.equal((await scenes())[0].id, bodyScene, '장면 순서는 그대로다');
  });

  await step('이어 읽기는 글 줄을 숨기고 장면 제목과 본문만 차례로 보이며, 본문이 없는 장면은 (본문 없음) 이다', async () => {
    await openSceneMenu();
    await click('.mode button', '이어 읽기');
    await closeSceneMenu();
    await waitFor(() => frameEval(`!!document.querySelector('ol.reading')`), '이어 읽기');
    assert.equal(await frameEval(`document.querySelectorAll('ol.reading .line').length`), 0, '글 줄이 없다');
    assert.equal((await shownParas(bodyScene)).length, 2);
    const empties = await frameEval(`[...document.querySelectorAll('ol.reading .body')].filter((x) => x.textContent.includes('(본문 없음)')).length`);
    assert.equal(empties, (await scenes()).length - 1);
    await shot('21-이어-읽기');
    // 여기서도 문단을 눌러 고친다
    const first = (await sceneBody(bodyScene))[0];
    await click(`[data-para="${first.id}"] .para-text`);
    await waitFor(() => frameEval(`!!document.querySelector('[data-editor="para-${first.id}"]')`), '이어 읽기의 고치는 칸');
    await press('Escape');
    await settled();
    await openSceneMenu();
    await click('.mode button', '목록');
    await closeSceneMenu();
    await waitFor(() => frameEval(`!document.querySelector('ol.reading') && document.querySelectorAll('.line').length > 0`), '목록');
  });

  await step('결과물 탭이 장면을 고르면(focus) 접힌 본문이 펼쳐져 강조되고, 고르기를 풀어도 펼친 채라 사람이 접는다', async () => {
    await hostEval(`post({ event: 'focus', targets: [] })`);
    await waitFor(() => frameEval(`document.querySelectorAll('.row.focus').length === 0`), '고르기 풀림');
    await openRowById(bodyScene);
    await click(`[data-body="${bodyScene}"] .body-toggle`);
    await waitFor(async () => (await shownParas(bodyScene)).length === 0, '접힘');
    await hostEval(`post({ event: 'focus', targets: [${JSON.stringify(bodyScene)}] })`);
    await waitFor(() => frameEval(`document.querySelectorAll('[data-body="${bodyScene}"] .para.focus').length === 2`), '펼쳐 강조');
    await hostEval(`post({ event: 'focus', targets: [] })`);
    await waitFor(() => frameEval(`document.querySelectorAll('.para.focus').length === 0`), '강조 풀림');
    assert.equal((await shownParas(bodyScene)).length, 2, '펼친 채다');
    await click(`[data-body="${bodyScene}"] .body-toggle`);
    await waitFor(async () => (await shownParas(bodyScene)).length === 0, '사람이 접음');
  });

  await step('스티커를 문단에 붙이면 그 문단 옆에 놓이고, 본문을 접으면 본문 줄 옆에 놓인다', async () => {
    // 오른쪽 칸이 열려 있으면 플러그인 화면이 좁아져(1000px 아래) 스티커를 줄로 늘어놓는다. 오른쪽 칸을 닫아 넓힌다
    await closeSidePanel();
    await waitFor(() => frameEval(`!matchMedia('(max-width: 1000px)').matches`), '넓은 화면');
    await openRowById(bodyScene);
    if ((await shownParas(bodyScene)).length === 0) await click(`[data-body="${bodyScene}"] .body-toggle`);
    await waitFor(async () => (await shownParas(bodyScene)).length === 2, '펼침');
    const para = (await sceneBody(bodyScene))[1];
    const r = await aiOp([
      { op: 'core.memo.add', as: '$m', input: { text: '이 문단의 시간을 정하자' } },
      { op: 'sticker.add', input: { memo: '$m', target: para.id } },
    ]);
    assert.ok(r.created.some((id) => id.startsWith('st')));
    await waitFor(() => frameEval(`!!document.querySelector('[data-memo-target="${para.id}"]')`), '문단의 스티커');
    await waitFor(() => frameEval(`(() => {
      const m = document.querySelector('[data-memo-target="${para.id}"]').getBoundingClientRect();
      const t = document.querySelector('[data-para="${para.id}"]').getBoundingClientRect();
      return Math.abs(m.top - t.top) < 4 && m.left >= t.right - 4;
    })()`), '문단 옆에 놓임');
    assert.match(await frameEval(`document.querySelector('[data-memo-target="${para.id}"] .where').textContent`), /의 문단 2$/);
    await shot('22-문단-스티커');
    await click(`[data-body="${bodyScene}"] .body-toggle`);
    await waitFor(() => frameEval(`(() => {
      const m = document.querySelector('[data-memo-target="${para.id}"]')?.getBoundingClientRect();
      const t = document.querySelector('[data-body="${bodyScene}"] .body-toggle').getBoundingClientRect();
      return !!m && Math.abs(m.top - t.top) < 4;
    })()`), '본문 줄 옆에 놓임');
  });

  await step('장면의 [들이기] 로 결과물을 고르면 이 장면 글을 미리 보이고, [바꾸기] 로 줄마다 문단이 된다', async () => {
    // 결과물 탭 단계에서 AI 가 만든 결과물이다. 그 첫 장면에 들인다.
    const arts = await frameEval(`call('readArtifacts').then((r) => r.artifacts.map((a) => ({ id: a.id, scenes: a.scenes.map((x) => x.key) })))`);
    assert.ok(arts.length >= 1, JSON.stringify(arts));
    const scene = arts[0].scenes[0];
    const before = (await sceneBody(scene)).length;
    await showTab('scene');
    await openRowById(scene);
    await click(`[data-row="${scene}"] .tools .icon`, '들이기');
    await waitFor(() => frameEval(`!!document.querySelector('[data-adopt="${scene}"] .pick')`), '결과물 목록');
    await click(`[data-adopt="${scene}"] .pick`, `결과물 ${arts[0].id}`);
    await waitFor(() => frameEval(`document.querySelector('[data-adopt="${scene}"] .preview')?.textContent === '영희가 눈 속에서 역에 닿았다.'`), '미리 보기');
    if (before) assert.match(await frameEval(`document.querySelector('[data-adopt="${scene}"] .warn').textContent`), /바꾸기는 지금 본문/);
    await shot('23-들이기-미리-보기');
    await click(`[data-adopt="${scene}"] .actions .btn`, '바꾸기');
    await waitFor(async () => JSON.stringify((await sceneBody(scene)).map((b) => b.display)) === JSON.stringify(['영희가 눈 속에서 역에 닿았다.']), '들인 본문');
    await waitFor(async () => (await shownParas(scene)).length === 1, '들인 본문이 펼쳐짐');
    const rev = (await (await fetch(`${U}/api/documents/${doc}/changes`, { headers: H(keys.ai) })).json());
    // 플러그인 논리가 돌려주는 요약은 영어다(aic.story 0.4.3, 화면 글만 한국어로 옮긴다)
    assert.ok(JSON.stringify(rev).includes(`Adopted from output ${arts[0].id}`), JSON.stringify(rev).slice(0, 400));
  });

  await step('[최근 결과물 전체 들이기] 는 가장 새 결과물의 장면을 모두 바꾸기로 들인다', async () => {
    const arts = await frameEval(`call('readArtifacts').then((r) => r.artifacts.map((a) => ({ id: a.id, createdAt: a.createdAt, scenes: a.scenes.map((x) => x.key) })))`);
    const newest = arts.slice().sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0];
    await showTab('scene');
    await openSceneMenu();
    await click('details[data-more="scene"] .more-menu .btn', '최근 결과물 전체 들이기');
    await waitFor(() => frameEval(`!!document.querySelector('[data-adopt="all"]')`), '전체 들이기 칸');
    await click('[data-adopt="all"] .actions .btn', '모두 들이기');
    const last = newest.scenes[newest.scenes.length - 1];
    await waitFor(async () => (await sceneBody(last)).some((b) => b.display === '철수는 오래 기다렸다.'), '모든 장면에 들임');
    await settled();
  });

  // 시각, 세계선, 메타데이터, 일어난 차례(novel.md 16절, 0.3.0)
  const factOf = async (id) => (await bodyOf()).facts.find((f) => f.id === id);
  const sceneOf = async (id) => (await bodyOf()).scenes.find((s) => s.id === id);
  const shownFacts = () => frameEval(`[...document.querySelectorAll('[data-list="fact"]')].map((x) => x.dataset.row)`);
  let timedFactId = null;
  let empire;

  await step('사실의 시각 칸에 시각을 적으면 사실이 일어난 차례의 맨 앞에 놓이고, 시각 없는 사실은 선 아래에 모인다', async () => {
    const facts = (await bodyOf()).facts.map((f) => f.id);
    assert.ok(facts.length >= 2, '사실이 둘 이상 있어야 한다');
    const target = facts[facts.length - 1];
    // 사실의 메타데이터 줄은 사실 탭의 펼친 줄에 있다
    await showTab('fact');
    await openRowById(target);
    await click(`[data-meta-of="${target}"] [data-meta="time"]`);
    await waitFor(() => frameEval(`!!document.querySelector('[data-time-form] [data-form-field="text"]')`), '시각 칸');
    await click('[data-time-form] [data-form-field="text"]');
    await type('1999년 12월');
    await press('Enter');
    await waitFor(async () => (await factOf(target))?.time?.shown === '1999년 12월', '시각 저장');
    await settled();
    await waitFor(async () => (await shownFacts())[0] === target, '맨 앞으로');
    assert.equal(await frameEval(`document.querySelector('[data-meta-of="${target}"] [data-meta="time"]').textContent`), '시각1999년 12월');
    assert.equal(await frameEval(`!!document.querySelector('li.untimed')`), true, '시각 없음 선');
    assert.equal(await frameEval(`document.querySelector('[data-row="${target}"] button.grip')`), null, '시각이 있는 사실은 끌어 옮기지 않는다');
    // 다음 단계들이 쓰는 사실
    timedFactId = target;
  });

  await step('세계선 판에서 세계선을 만들고, 사실의 세계선 칸으로 꼬리표를 달고, 칩으로 거른다', async () => {
    // 세계선과 달력 판은 사실 목록 머리의 🌐 버튼이 연다
    await showTab('fact');
    await click('section .head .world-btn');
    await waitFor(() => frameEval(`!!document.querySelector('[data-panel="worlds"]')`), '세계선 판');
    await click('[data-panel="worlds"] .btn', '+ 세계선');
    await waitFor(() => frameEval(`!!document.querySelector('[data-world-form] [data-form-field="name"]')`), '세계선 칸');
    await click('[data-world-form] [data-form-field="name"]');
    await type('제국');
    await click('[data-world-form] .btn', '저장');
    await waitFor(async () => (await bodyOf()).worlds?.some((w) => w.name === '제국'), '세계선 저장');
    empire = (await bodyOf()).worlds.find((w) => w.name === '제국').id;
    await settled();
    await openRowById(timedFactId);
    await click(`[data-meta-of="${timedFactId}"] [data-meta="worlds"]`);
    await waitFor(() => frameEval(`!!document.querySelector('[data-picker="worlds"] [data-pick="${empire}"]')`), '세계선 고르기');
    await click(`[data-picker="worlds"] [data-pick="${empire}"]`);
    await click('[data-picker="worlds"] .btn', '저장');
    await waitFor(async () => (await factOf(timedFactId))?.meta.worlds.includes(empire), '꼬리표');
    await settled();
    await waitFor(() => frameEval(`document.querySelector('[data-meta-of="${timedFactId}"] .wtag')?.textContent === '제국'`), '꼬리표가 보임');
    const all = (await shownFacts()).length;
    await click(`[data-chip="${empire}"]`);
    await waitFor(async () => JSON.stringify(await shownFacts()) === JSON.stringify([timedFactId]), '거른 목록');
    await click('[data-chip=""]');
    await waitFor(async () => (await shownFacts()).length === all, '모두');
  });

  await step('지구 달력을 복사해 원년을 바꾼 달력을 세계선에 주면 그 사실이 그 달력으로 보이고, 저장된 시각은 그대로다', async () => {
    const before = (await factOf(timedFactId)).time;
    await click('[data-calendar="earth"] .icon', '복사');
    await waitFor(() => frameEval(`!!document.querySelector('[data-calendar-form] [data-form-field="epoch"]')`), '달력 칸');
    for (const [k, v] of [['name', '제국력'], ['epoch', '1901년'], ['eraForward', '제국력'], ['eraBackward', '제국 이전']]) {
      await click(`[data-calendar-form] [data-form-field="${k}"]`);
      await frameEval(`document.querySelector('[data-calendar-form] [data-form-field="${k}"]').select()`);
      await type(v);
    }
    await click('[data-calendar-form] .btn', '저장');
    await waitFor(async () => (await bodyOf()).calendars?.some((x) => x.name === '제국력'), '달력 저장');
    const cal = (await bodyOf()).calendars.find((x) => x.name === '제국력').id;
    await settled();
    await frameEval(`(() => { const s = document.querySelector('[data-world="${empire}"] select'); s.value = ${JSON.stringify(cal)}; s.dispatchEvent(new Event('change')); })()`);
    await waitFor(async () => (await bodyOf()).worlds.find((w) => w.id === empire)?.calendar === cal, '세계선의 달력');
    const after = (await factOf(timedFactId)).time;
    assert.equal(after.shown, '제국력 99년 12월');
    assert.equal(after.lo, before.lo, '저장된 시각은 그대로');
    await settled();
    await openRowById(timedFactId);
    await waitFor(() => frameEval(`document.querySelector('[data-meta-of="${timedFactId}"] [data-meta="time"]')?.textContent === '시각제국력 99년 12월'`), '화면의 시각');
    await click('[data-panel="worlds"] .btn', '닫기');
    await waitFor(() => frameEval(`!document.querySelector('[data-panel="worlds"]')`), '판 닫힘');
  });

  const firstScene = (await scenes())[0].id;
  await step('장면의 메타데이터 줄에서 다루는 사실과 시점을 고르면, 장면의 시각이 그 사실에서 온다', async () => {
    await showTab('scene');
    await openRowById(firstScene);
    await click(`[data-meta-of="${firstScene}"] [data-meta="facts"]`);
    await waitFor(() => frameEval(`!!document.querySelector('[data-picker="facts"] [data-pick="${timedFactId}"]')`), '사실 고르기');
    await click(`[data-picker="facts"] [data-pick="${timedFactId}"]`);
    await click('[data-picker="facts"] .btn', '저장');
    await waitFor(async () => (await sceneOf(firstScene))?.meta.facts.includes(timedFactId), '다루는 사실');
    await settled();
    await openRowById(firstScene);
    await waitFor(() => frameEval(`document.querySelector('[data-meta-of="${firstScene}"] [data-meta="time"]')?.textContent.includes('제국력 99년 12월(사실에서)')`), '장면의 시각');
    const person = (await bodyOf()).nodes.find((x) => x.kind === '인물').id;
    await openRowById(firstScene);
    await click(`[data-meta-of="${firstScene}"] [data-meta="pov"]`);
    await waitFor(() => frameEval(`!!document.querySelector('[data-picker="pov"] select')`), '시점 고르기');
    await frameEval(`(() => { const s = document.querySelector('[data-picker="pov"] select'); s.value = ${JSON.stringify(person)}; s.dispatchEvent(new Event('change')); })()`);
    await waitFor(async () => (await sceneOf(firstScene))?.meta.pov === person, '시점');
  });

  await step('일어난 차례 보기는 장면을 다루는 사실 옆에 놓고, 장면 카드를 다른 사실 옆으로 끌면 그 사실도 다룬다', async () => {
    await showTab('scene');
    await openSceneMenu();
    await click('.mode button', '일어난 차례');
    await closeSceneMenu();
    await waitFor(() => frameEval(`!!document.querySelector('[data-occur] [data-card="${firstScene}"]')`), '일어난 차례 보기');
    assert.equal(await frameEval(`document.querySelector('[data-card="${firstScene}"]').closest('.cell').previousElementSibling.dataset.factCell`), timedFactId);
    const other = (await bodyOf()).facts.find((f) => !f.time).id;
    await send('Input.setInterceptDrags', { enabled: true });
    const card = await locate(`[data-card="${firstScene}"]`);
    const target = await locate(`[data-fact-cell="${other}"]`);
    const dragStarted = new Promise((resolve) => {
      const prev = ws.onmessage;
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.method === 'Input.dragIntercepted') {
          ws.onmessage = prev;
          resolve(m.params.data);
        }
        prev(e);
      };
    });
    await drag(card, { x: card.x, y: card.y + 30 }, 4);
    const data = await Promise.race([dragStarted, sleep(3000).then(() => null)]);
    assert.ok(data, '끌기가 시작되지 않았다');
    for (const type of ['dragEnter', 'dragOver', 'drop']) await send('Input.dispatchDragEvent', { type, x: target.x, y: target.y, data });
    await send('Input.setInterceptDrags', { enabled: false });
    await waitFor(async () => (await sceneOf(firstScene))?.meta.facts.includes(other), '끌어 더함');
    assert.ok((await sceneOf(firstScene)).meta.facts.includes(timedFactId), '있던 사실은 그대로');
    await settled();
    await shot('occurred');
    await openSceneMenu();
    await click('.mode button', '읽는 차례');
    await closeSceneMenu();
    await waitFor(() => frameEval(`!document.querySelector('[data-occur]')`), '읽는 차례로');
  });

  await step('사실이 없는 긴 시간은 띠 하나로 줄여 그 길이를 글로 적는다', async () => {
    await aiOp([
      { op: 'row.add', input: { list: 'fact', lines: ['다음 날'], time: { text: '1999년 12월 2일' } } },
      { op: 'row.add', input: { list: 'fact', lines: ['그다음 날'], time: { text: '1999년 12월 3일' } } },
      { op: 'row.add', input: { list: 'fact', lines: ['백 년 뒤'], time: { text: '2099년 12월 3일' } } },
    ]);
    // 띠는 사실 목록의 시각 차례에 있다
    await showTab('fact');
    // 띠의 글은 플러그인 논리가 준다. 논리의 글은 영어이고 길이의 단위만 달력의 것이다(aic.story 0.4.3 부터, 화면이 옮기지 않는다)
    await waitFor(() => frameEval(`[...document.querySelectorAll('li.gap-band')].some((x) => x.textContent === 'gap of ≈ 100년')`), '띠').catch(async (e) => {
      throw new Error(`${e.message}, 지금 띠: ${JSON.stringify(await frameEval(`[...document.querySelectorAll('li.gap-band')].map((x) => x.textContent)`))}`);
    });
    await settled();
  });

  // 옮기기(032 10.1절). 두 번째 스토리 인스턴스로 옮겼다가 돌아온다.
  const instancesOf = async () => (await fetch(`${U}/api/documents/${doc}/instances`, { headers: H(keys.ai) })).json();
  // 옮기기의 확인은 화면이 그린 기준으로 간다(032 10.3절). 그 revision 까지 화면이 다 그렸다고 알린 뒤에 누른다.
  const drawnUpTo = (rev) => hostEval(`!!drawnRev && seqOf(drawnRev) >= ${Number(rev.slice(1))}`);
  // 인스턴스를 옮긴 뒤에는 장면 줄이 보이는 것만으로는 옛 인스턴스의 그림일 수 있다. 그 인스턴스로 읽고 그린 것까지 기다린다.
  const drawnOn = (inst) => hostEval(`shownInstance === ${JSON.stringify(inst)} && !!drawnRev && drawnRev === latestRev`);
  const p1Scenes = (await scenes()).length;

  await step('AI 가 인스턴스를 더하면 위쪽 줄에 지금 편집 인스턴스가 나오고, 왼쪽 화면 목록에 인스턴스가 종류와 함께 나온다(032 27절)', async () => {
    // 처음 인스턴스의 이름은 올린 플러그인의 title 이다(aic.story 0.4.3 부터 Story List)
    assert.equal(await hostEval(`document.getElementById('editing').textContent`), '지금: Story List(p1)');
    // 화면이 하나여도 왼쪽 목록은 보인다. 그 줄은 지금 고치는 화면이라 옮기기를 누를 수 없다
    await waitFor(() => hostEval(`!document.getElementById('switchMenuWrap').hidden`), '왼쪽 화면 목록');
    assert.equal(await hostEval(`document.querySelectorAll('#switchMenu button[data-instance]').length`), 1);
    const base = (await concept(keys.ai)).base;
    const added = JSON.parse(await mcp('add_instance', { document: doc, request_id: `ai-${(reqNo += 1)}`, base_revision: base, package: 'aic.story', title: '둘째 이야기' }));
    assert.equal(added.ok, true, JSON.stringify(added));
    await waitFor(() => hostEval(`document.querySelectorAll('#switchMenu button[data-instance]').length === 2`), '둘째 줄');
    assert.equal(await hostEval(`document.getElementById('editing').textContent`), '지금: Story List(p1)', '더한다고 옮겨지지 않는다');
    // 화면이 인스턴스 더하기를 다시 읽고 그린 뒤에 고른다. 사람의 확인은 화면이 그린 것까지다
    await waitFor(() => drawnUpTo(added.revision), '다시 그리기');
    const items = await hostEval(`[...document.querySelectorAll('#switchMenu button[data-instance]')].map((b) => [b.textContent, b.disabled])`);
    // 아래 글은 플러그인 이름이다(올린 플러그인의 title). 아이콘은 img 라 글에 들지 않는다
    assert.deepEqual(items, [['Story List(p1)Story List, 지금 고치는 중', true], ['둘째 이야기(p2)Story List', false]]);
    await shot('10-옮기기-목록');
  });

  // 사람이 화면에서 목적지를 고르면 AI 의 확인을 기다리지 않고 바로 옮긴다(032 3.4절 "사람은 바로 옮긴다", rawdev 2026-11-22). 전에는 이 단계가
  // "AI 의 확인을 기다리는 띠" 와 answer_switch 를 봤다. 그 흐름은 사람이 고른 옮기기에서는 더 생기지 않는다
  await step('사람이 목적지를 고르면 AI 의 확인 없이 바로 옮겨 주 화면이 그 인스턴스의 화면으로 바뀐다', async () => {
    await hostClick('#switchMenu button', '둘째 이야기');
    await waitFor(() => hostEval(`document.getElementById('editing').textContent === '지금: 둘째 이야기(p2)' && document.getElementById('band').hidden`), '옮김');
    const inst = await instancesOf();
    assert.equal(inst.proposal, null, '열린 제안이 남지 않는다');
    assert.equal(inst.lastSwitch.mode, 'direct');
    await waitFor(() => frameEval(`document.querySelectorAll('[data-row]').length === 0`), '둘째 이야기의 빈 화면');
    assert.equal(await hostEval(`document.getElementById('view').getAttribute('title')`), '둘째 이야기');
    await shot('12-옮긴-뒤');
  });

  await step('옮긴 뒤 화면의 조작은 편집 인스턴스로 가고, 처음 인스턴스는 그대로다', async () => {
    await click('.btn', '+ 장면');
    await waitFor(() => frameEval(`!!document.querySelector('[data-editor]')`), '고치는 칸');
    await type('둘째 이야기의 첫 장면');
    await press('Enter');
    await waitFor(async () => (await scenes()).length === 1, '새 장면');
    const p1 = await (await fetch(`${U}/api/documents/${doc}/concept?instance=p1`, { headers: H(keys.human) })).json();
    assert.equal((p1.withOthers ?? p1.body).scenes.length, p1Scenes);
    assert.equal((await concept()).instance, 'p2');
  });

  await step('AI 가 돌아가자고 하면 띠에 이유와 [옮기기] [그대로 두기] 가 나오고, [그대로 두기] 는 제안을 닫는다', async () => {
    const p = JSON.parse(await mcp('propose_switch', { document: doc, request_id: `ai-${(reqNo += 1)}`, base_revision: (await concept(keys.ai)).base, to: 'p1', reason: '첫 이야기의 장면을 마저 쓰자' }));
    assert.equal(p.ok, true, JSON.stringify(p));
    await waitFor(() => hostEval(`document.getElementById('band').textContent.includes('이유: 첫 이야기의 장면을 마저 쓰자')`), '띠');
    assert.deepEqual(await hostEval(`[...document.querySelectorAll('#band button')].map((b) => b.textContent)`), ['옮기기', '그대로 두기']);
    await shot('13-AI-제안');
    await hostClick('#band button', '그대로 두기');
    await waitFor(() => hostEval(`document.getElementById('band').hidden`), '띠 닫힘');
    assert.equal(await hostEval(`document.getElementById('editing').textContent`), '지금: 둘째 이야기(p2)');
    assert.equal((await instancesOf()).proposal, null);
  });

  await step('AI 의 제안에 [옮기기] 를 누르면 처음 인스턴스로 돌아온다', async () => {
    const p = JSON.parse(await mcp('propose_switch', { document: doc, request_id: `ai-${(reqNo += 1)}`, base_revision: (await concept(keys.ai)).base, to: 'p1' }));
    assert.equal(p.ok, true, JSON.stringify(p));
    await waitFor(() => hostEval(`document.getElementById('band').textContent.includes('옮기자고 합니다')`), '띠');
    await hostClick('#band button', '옮기기');
    await waitFor(() => hostEval(`document.getElementById('editing').textContent === '지금: Story List(p1)' && document.getElementById('band').hidden`), '돌아옴');
    await waitFor(async () => (await scenes()).length === p1Scenes && drawnOn('p1'), '처음 이야기의 화면');
  });

  // 사람이 고른 옮기기의 [그만 기다리기] 단계는 지웠다. 사람이 고른 옮기기는 바로 옮겨지므로(032 3.4절) 그 띠가 화면에서 생기지 않는다.
  // [그만 기다리기] 는 옛 코어가 남긴 waiting_ai 제안에만 쓰인다(032 33절 9번 나)

  await step('읽기만 하는 보기(capabilities().edit 가 거짓)는 고치는 도구를 숨기고, 눌러도 고치는 칸이 열리지 않으며 보내지 않는다', async () => {
    // 코어는 아직 늘 참을 준다(보조 보기는 E 단계). 화면이 그 값을 따르는지는 값을 바꿔 그려 본다
    await frameEval(`canEdit = false; render(); true`);
    assert.equal(await frameEval(`document.getElementById('stage').classList.contains('readonly')`), true);
    assert.equal(await frameEval(`[...document.querySelectorAll('.row .tools')].every((x) => getComputedStyle(x).display === 'none')`), true, '줄 도구가 숨음');
    const before = (await concept()).base;
    // 이 단계의 화면은 옮기기 시험 뒤의 인스턴스라 줄이 없을 수 있다. 줄을 누르는 대신 화면이 고치기와 보내기에 쓰는 함수를 부른다
    await frameEval(`startEdit({ key: 'newrow-fact', draft: '', build: (text) => [{ op: 'row.add', input: { list: 'fact', lines: [text] } }] }); true`);
    assert.equal(await frameEval(`!!document.querySelector('[data-editor]') || !!editor`), false, '고치는 칸이 열리지 않음');
    assert.equal(await frameEval(`send([{ op: 'row.add', input: { list: 'fact', lines: ['읽기 보기에서 보냄'] } }])`), null, '보내지 않음');
    assert.match(await frameEval(`document.getElementById('toast').textContent`), /읽기만 하는 보기/);
    assert.equal((await concept()).base, before, '보낸 것이 없다');
    await frameEval(`canEdit = true; render(); true`);
    await waitFor(() => frameEval(`!document.getElementById('stage').classList.contains('readonly')`), '편집으로 돌아옴');
  });

  await step('좁은 창에서도 가로로 넘치지 않고 글을 고칠 수 있다', async () => {
    // 인물과 장소 칸은 닫힌 채 시작한다. 열어 두고 좁힌다
    await openSide();
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    const over = await frameEval(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
    assert.ok(over <= 0, `가로로 ${over}px 넘친다`);
    const first = await frameEval(`document.getElementById('middle').getBoundingClientRect().top < document.querySelector('[aria-label="인물과 장소"]').getBoundingClientRect().top`);
    assert.equal(first, true, '좁은 창에서는 본문이 먼저 온다');
    await shot('07-좁은-창');
    await send('Emulation.setDeviceMetricsOverride', WIDE);
  });

  await step('어두운 화면에서도 그려진다', async () => {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await sleep(200);
    const bg = await frameEval(`getComputedStyle(document.body).backgroundColor`);
    assert.equal(bg, 'rgb(25, 27, 30)');
    await shot('09-어두운-화면');
    await send('Emulation.setEmulatedMedia', { features: [] });
  });

  // E 단계(032 10.2절, 21절): 외부 연결 기본 화면, 사람의 보고 처리, 보기 탭, 외부 결과 메모의 그림, 글 복사.
  // 시험용 외부 연결 서버(tests/fixtures/link-server.ts)를 따로 켜고, 코어의 연결 정의 파일(data/connections.json)에 그 주소를 적는다.
  // 코어는 그 파일을 부를 때마다 읽는다. 사람이 도구에서 손보는 것은 그 서버의 표준 입력으로 흉내 낸다.
  const linkProc = spawn(process.execPath, ['--import', 'tsx', 'tests/fixtures/link-server-http.ts'], { cwd: root, stdio: ['pipe', 'pipe', 'inherit'] });
  process.on('exit', () => linkProc.kill());
  const linkLines = [];
  const linkWaiters = [];
  let linkBuf = '';
  linkProc.stdout.on('data', (c) => {
    linkBuf += c;
    for (let i; (i = linkBuf.indexOf('\n')) >= 0; ) {
      const v = JSON.parse(linkBuf.slice(0, i));
      linkBuf = linkBuf.slice(i + 1);
      const w = linkWaiters.shift();
      if (w) w(v);
      else linkLines.push(v);
    }
  });
  const linkReply = () => new Promise((r) => (linkLines.length ? r(linkLines.shift()) : linkWaiters.push(r)));
  const linkCmd = async (cmd) => {
    linkProc.stdin.write(`${JSON.stringify(cmd)}\n`);
    const r = await linkReply();
    assert.equal(r.ok, true, JSON.stringify(r));
    return r;
  };
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const linkOf = async (inst) => (await fetch(`${U}/api/documents/${doc}/link/${inst}`, { headers: H(keys.human) })).json();
  // 외부 연결이 편집 인스턴스인 동안은 개념 읽기에 인스턴스를 적어야 한다(개념 인스턴스가 둘이다). 기준은 작업의 마지막 revision 을 쓴다
  const lastRev = async () => (await instancesOf()).latest;
  const humanId = (await (await fetch(`${U}/api/whoami`, { headers: H(keys.human) })).json()).id;
  const linkState = { inst: null, artifact: null, scenes: null, rep: null, report: null };
  const linkText = () => hostEval(`document.getElementById('linkView').textContent`);

  await step('외부 연결 인스턴스로 옮기면 iframe 대신 호스트가 그린 기본 화면이 보이고, 보내기와 갱신 버튼은 없다', async () => {
    const { url } = await Promise.race([linkReply(), sleep(30000).then(() => { throw new Error('시험용 외부 연결 서버가 켜지지 않았다'); })]);
    fs.writeFileSync(path.join(tmp, 'data/connections.json'), JSON.stringify({ 'picture-tool': { transport: 'http', url, title: '그림 도구' } }));
    const ids = (await scenes()).slice(0, 2).map((x) => x.id);
    const begun = await mcp('begin_generation', { document: doc, request_id: `gen-${(reqNo += 1)}`, base_revision: (await concept(keys.ai)).base, scope: ids, instance: 'p1' });
    const gen = JSON.parse(begun.slice(0, begun.indexOf('\n\nMaterial text\n'))).generation;
    const fin = JSON.parse(await mcp('finish_generation', { document: doc, generation: gen, body: `<<${ids[0]}>>\n눈이 그친 아침, 영희가 역에 닿았다.\n\n<<${ids[1]}>>\n철수는 모자를 고쳐 썼다.` }));
    assert.equal(fin.ok, true, JSON.stringify(fin));
    const added = JSON.parse(await mcp('add_instance', { document: doc, request_id: `ai-${(reqNo += 1)}`, base_revision: (await concept(keys.ai)).base, connection: 'picture-tool' }));
    assert.equal(added.ok, true, JSON.stringify(added));
    Object.assign(linkState, { inst: added.instance, artifact: fin.artifact, scenes: ids });
    const p = JSON.parse(await mcp('propose_switch', { document: doc, request_id: `ai-${(reqNo += 1)}`, base_revision: added.revision, to: added.instance, reason: '그림 도구로 보내자' }));
    assert.equal(p.ok, true, JSON.stringify(p));
    await waitFor(() => drawnUpTo(added.revision), '다시 그리기');
    await waitFor(() => hostEval(`document.getElementById('band').textContent.includes('그림 도구로 보내자')`), '띠');
    await hostClick('#band button', '옮기기');
    await waitFor(() => hostEval(`document.getElementById('editing').textContent === '지금: 그림 도구(${added.instance})'`), '옮김');
    await waitFor(() => hostEval(`!document.getElementById('linkView').hidden && document.getElementById('view').hidden && !!document.querySelector('#linkView .link-screen')`), '기본 화면');
    const head = await linkText();
    assert.match(head, new RegExp(`그림 도구\\(${added.instance}\\)`));
    assert.match(head, /연결 picture-tool/);
    assert.match(head, /아직 보낸 표현이 없습니다/);
    const buttons = await hostEval(`[...document.querySelectorAll('#linkView button')].map((b) => b.textContent)`);
    assert.ok(!buttons.some((b) => /보내기|갱신/.test(b)), `보내기와 갱신 버튼이 없다: ${buttons}`);
    // 호스트가 그린 화면은 그 읽기의 기준이 그린 기준이다(032 21절)
    await waitFor(() => hostEval(`screenKind === 'link' && frameRenders && drawnRev === latestRev`), '그린 기준');
    await shot('20-외부-연결-기본-화면');
  });

  await step('AI 가 보내고 사람이 도구에서 고친 것을 관찰하면 link 알림으로 표현과 대응표, 보고, 실행 기록이 기본 화면에 나온다', async () => {
    assert.ok(linkState.inst, '앞 단계가 외부 연결을 만들지 못했다');
    const sent = JSON.parse(await mcp('send_artifact', { document: doc, request_id: `ai-${(reqNo += 1)}`, artifact: linkState.artifact, label: '수채화' }));
    assert.equal(sent.ok, true, JSON.stringify(sent));
    linkState.rep = sent.transmission.representation;
    await waitFor(async () => (await linkText()).includes('수채화'), '표현');
    await linkCmd({ edit: { externalId: linkState.rep.externalId, change: { kind: 'edited', key: linkState.scenes[0], text: '사람이 도구에서 고친 글' } } });
    const o = JSON.parse(await mcp('observe_representation', { document: doc, representation: linkState.rep.id }));
    assert.equal(o.ok, true, JSON.stringify(o));
    await waitFor(async () => (await linkText()).includes('처리하지 않은 보고 1'), '보고 표시');
    assert.match(await linkText(), /도구 aic-test-link 0\.1\.0, 프로토콜 aic-link\/0\.1, 지원: /);
    await hostClick(`#linkView [data-toggle="${linkState.rep.id}"]`);
    await waitFor(() => hostEval(`!!document.querySelector('#linkView [data-report]')`), '펼침');
    const body = await linkText();
    assert.match(body, /대응표/);
    assert.ok(body.includes('사람이 도구에서 고친 글'), body);
    assert.match(body, /실행 기록/);
    assert.deepEqual(await hostEval(`[...document.querySelectorAll('#linkView [data-report] button')].map((b) => b.textContent)`), ['반영함', '나중에', '반영 안 함']);
    linkState.report = await hostEval(`document.querySelector('#linkView [data-report]').dataset.report`);
    await shot('21-보고');
  });

  await step('보고 처리: 이유가 비면 보내지 않고, 이유를 적어 [반영 안 함] 을 누르면 처리한 보고로 옮겨지고 AI 의 read_reports 에도 나온다', async () => {
    assert.ok(linkState.report, '앞 단계가 보고를 받지 못했다');
    const sel = `#linkView [data-report="${linkState.report}"]`;
    await hostClick(`${sel} button`, '반영 안 함');
    await waitFor(() => hostEval(`document.getElementById('status').textContent.includes('처리 이유를 적어야 보냅니다')`), '이유 없음 알림');
    assert.equal((await linkOf(linkState.inst)).representations[0].settled.count, 0, '보내지 않았다');
    await hostClick(`${sel} input[data-reason]`);
    await type('도구에서 고친 표현은 개념에 옮기지 않는다');
    await hostClick(`${sel} button`, '반영 안 함');
    await waitFor(() => hostEval(`!!document.querySelector('#linkView [data-settled="${linkState.report}"]') && !document.querySelector('${sel}')`), '처리한 보고로 옮김');
    assert.match(await hostEval(`document.querySelector('#linkView [data-settled]').textContent`), /반영 안 함, 이유: 도구에서 고친 표현은 개념에 옮기지 않는다/);
    const read = (await linkOf(linkState.inst)).representations[0];
    assert.equal(read.reports.length, 0);
    assert.equal(read.settled.reports[0].settlement.participant, humanId);
    const forAi = await mcp('read_reports', { document: doc, instance: linkState.inst });
    assert.match(forAi, /1 settled report, last settlement .* ignored \(도구에서 고친 표현은 개념에 옮기지 않는다\)/);
    await shot('22-보고-처리');
  });

  await step('보기 탭: 옮기기 목록의 [보기] 로 스토리 화면을 열면 편집이 꺼진 채 보이고, 고치기는 거절되며, 주 화면과 그린 기준은 그대로다', async () => {
    const mainFrame = frameSession;
    const drawnBefore = await hostEval('drawnRev');
    // 지금 주 화면의 인스턴스에는 [보기] 가 없다
    assert.deepEqual(await hostEval(`[...document.querySelectorAll('#switchMenu [data-view]')].map((b) => b.dataset.view)`), ['p1', 'p2']);
    await hostClick('#switchMenu [data-view="p1"]');
    await waitFor(() => frameSession !== mainFrame, '보기 화면');
    try {
      await waitFor(() => frameEval(`typeof canEdit !== 'undefined' && canEdit === false && document.getElementById('stage').classList.contains('readonly') && document.querySelectorAll('[data-row]').length > 0`), '편집이 꺼진 스토리 화면', 15000);
      assert.equal(await hostEval(`!document.getElementById('tabView').hidden && document.getElementById('tabView').getAttribute('aria-selected') === 'true' && document.getElementById('side').classList.contains('wide')`), true);
      // 보기는 고치기와 선택 보내기가 꺼진다. 화면의 언어(032 36절)와 작업 파일 읽기의 한도(files)는 주 화면처럼 받는다
      const caps = await frameEval(`call('capabilities', {})`);
      assert.equal(caps.edit, false, JSON.stringify(caps));
      assert.equal(caps.selection, false, JSON.stringify(caps));
      assert.equal(caps.language, 'ko', JSON.stringify(caps));
      const before = await lastRev();
      assert.ok(before, '마지막 revision');
      const refused = await frameEval(`call('applyOperation', { base: ${JSON.stringify(before)}, steps: [{ op: 'row.add', input: { list: 'fact', lines: ['보기에서 보냄'] } }] }).then(() => '보냄', (e) => e.message)`);
      assert.match(refused, /읽기만 하는 보기/);
      assert.equal(await lastRev(), before, '보낸 것이 없다');
      assert.equal(await hostEval(`document.getElementById('editing').textContent`), `지금: 그림 도구(${linkState.inst})`, '주 화면은 바뀌지 않는다');
      assert.equal(await hostEval(`screenKind === 'link' && !document.getElementById('linkView').hidden`), true);
      assert.equal(await hostEval('drawnRev'), drawnBefore, '보기의 그림은 그린 기준이 되지 않는다');
      await shot('23-보기-탭');
    } finally {
      frameSession = mainFrame;
    }
    await hostClick('#viewHead [data-close-view]');
    await waitFor(() => hostEval(`document.getElementById('tabView').hidden && !document.querySelector('#viewBody iframe') && document.getElementById('tabMemo').getAttribute('aria-selected') === 'true'`), '보기 닫힘');
  });

  await step('외부 결과 메모: 도구 이름과 링크와 그림 파일로 만들면 메모함에 "외부 결과" 와 그림이 보이고, 누르면 크게 보인다. svg 와 2MB 넘는 파일은 화면이 먼저 알린다', async () => {
    const files = { png: path.join(tmp, 'pic.png'), svg: path.join(tmp, 'pic.svg'), big: path.join(tmp, 'big.png') };
    fs.writeFileSync(files.png, PNG);
    fs.writeFileSync(files.svg, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    fs.writeFileSync(files.big, Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(2 * 1024 * 1024, 1)]));
    const pick = async (file) => {
      const { root: r } = await send('DOM.getDocument', { depth: 0 });
      const { nodeId } = await send('DOM.querySelector', { nodeId: r.nodeId, selector: '[data-external-form] input[data-image-file]' });
      await send('DOM.setFileInputFiles', { nodeId, files: [file] });
    };
    // [외부 결과] 버튼은 오른쪽 칸의 메모함 탭에 있다
    await openSidePanel('memo');
    await hostClick('#newExternal');
    await waitFor(() => hostEval(`!!document.querySelector('[data-external-form]')`), '외부 결과 칸');
    await hostClick('[data-external-form] input[name="tool"]');
    await type('Midjourney');
    await hostClick('[data-external-form] input[name="link"]');
    await type('https://example.com/cover');
    await hostClick('[data-external-form] textarea[name="text"]');
    await type('표지 시안');
    await pick(files.svg);
    await waitFor(() => hostEval(`document.getElementById('status').textContent.includes('SVG 와 HTML 은 받지 않습니다')`), 'svg 거절 알림');
    await pick(files.big);
    await waitFor(() => hostEval(`document.getElementById('status').textContent.includes('2MB 까지')`), '크기 알림');
    assert.equal(await hostEval(`!!document.querySelector('[data-image-preview]')`), false);
    await pick(files.png);
    await waitFor(() => hostEval(`document.querySelector('[data-image-preview] img')?.naturalWidth > 0`), '미리 보기');
    await hostClick('[data-external-form] .btn', '저장');
    await waitFor(() => hostEval(`!document.querySelector('[data-external-form]') && [...document.querySelectorAll('.memo-item.external')].some((m) => m.textContent.includes('외부 결과: Midjourney'))`), '외부 결과 메모');
    const item = `[...document.querySelectorAll('.memo-item.external')].find((m) => m.textContent.includes('외부 결과: Midjourney'))`;
    assert.match(await hostEval(`${item}.textContent`), /대응, 갱신, 보고 없음/);
    assert.match(await hostEval(`${item}.textContent`), /표지 시안/);
    assert.deepEqual(await hostEval(`(() => { const a = ${item}.querySelector('a'); return [a.getAttribute('href'), a.getAttribute('rel')]; })()`), ['https://example.com/cover', 'noopener noreferrer']);
    await waitFor(() => hostEval(`(() => { const i = ${item}.querySelector('img'); return !!i && i.src.startsWith('blob:') && i.naturalWidth > 0; })()`), '그림');
    const memos = (await (await fetch(`${U}/api/documents/${doc}/memos`, { headers: H(keys.human) })).json()).memos;
    const made = memos.find((m) => m.external?.tool === 'Midjourney');
    assert.equal(made.external.image.mediaType, 'image/png');
    assert.equal(made.external.image.size, PNG.length);
    // 키는 img 주소에 넣지 않는다
    assert.equal(await hostEval(`[...document.querySelectorAll('img')].some((i) => (i.getAttribute('src') ?? '').includes(${JSON.stringify(keys.human)}))`), false);
    await hostClick(`.memo-item.external .thumb`);
    await waitFor(() => hostEval(`!document.getElementById('imageDialog').hidden && document.getElementById('imageDialogImg').naturalWidth > 0`), '크게 보기');
    await shot('24-외부-결과-그림');
    await hostClick('#imageDialogClose');
    await waitFor(() => hostEval(`document.getElementById('imageDialog').hidden`), '크게 보기 닫힘');
    // 붙여 넣기로도 그림을 받는다
    await hostClick('#newExternal');
    await waitFor(() => hostEval(`!!document.querySelector('[data-external-form]')`), '외부 결과 칸');
    await hostEval(`(() => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(PNG.toString('base64'))}), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }));
      document.querySelector('[data-external-form] .drop').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      return true;
    })()`);
    await waitFor(() => hostEval(`document.querySelector('[data-image-preview] img')?.naturalWidth > 0`), '붙여 넣은 그림');
    await hostClick('[data-external-form] .btn', '취소');
    await waitFor(() => hostEval(`!document.querySelector('[data-external-form]')`), '칸 닫힘');
  });

  await step('결과물 탭: 장면 옆에 보낸 표현과 처리하지 않은 보고 수가 보이고, 다른 결과물 기준의 보고는 따로 적는다. [글 복사] 는 재료 글과 본문을 한 번에 복사한다', async () => {
    assert.ok(linkState.rep, '앞 단계가 표현을 만들지 못했다');
    // 둘째 장면에 대한 새 보고 하나
    await linkCmd({ edit: { externalId: linkState.rep.externalId, change: { kind: 'edited', key: linkState.scenes[1], text: '둘째 장면을 도구에서 고침' } } });
    const o = JSON.parse(await mcp('observe_representation', { document: doc, representation: linkState.rep.id }));
    assert.equal(o.ok, true, JSON.stringify(o));
    await openSidePanel('artifact');
    const pickArtifact = (id) => hostEval(`(() => { const s = document.querySelector('#artifactHead select'); s.value = ${JSON.stringify(id)}; s.dispatchEvent(new Event('change')); return true; })()`);
    await waitFor(() => hostEval(`!!document.querySelector('#artifactHead select')`), '결과물 고르기');
    await pickArtifact(linkState.artifact);
    const badge = (key) => hostEval(`document.querySelector('.scene-links[data-key="${key}"]')?.textContent ?? ''`);
    await waitFor(async () => (await badge(linkState.scenes[1])) === '표현 수채화, 처리하지 않은 보고 1', '보고 수');
    assert.equal(await badge(linkState.scenes[0]), '표현 수채화');
    await shot('25-결과물-탭-표현');
    // 새 결과물이 들어오면 그 결과물을 연다. 앞 결과물을 기준으로 한 보고는 지금 글에 붙이지 않는다
    const ids = linkState.scenes;
    const begun = await mcp('begin_generation', { document: doc, request_id: `gen-${(reqNo += 1)}`, base_revision: await lastRev(), scope: ids, instance: 'p1' });
    assert.ok(begun.includes('\n\nMaterial text\n'), begun.slice(0, 300));
    const gen = JSON.parse(begun.slice(0, begun.indexOf('\n\nMaterial text\n'))).generation;
    const fin = JSON.parse(await mcp('finish_generation', { document: doc, generation: gen, body: `<<${ids[0]}>>\n새 글 하나.\n\n<<${ids[1]}>>\n새 글 둘.` }));
    assert.equal(fin.ok, true, JSON.stringify(fin));
    await waitFor(() => hostEval(`document.getElementById('artifactHead').textContent.includes(${JSON.stringify(fin.artifact)})`), '새 결과물');
    await waitFor(() => hostEval(`document.getElementById('artifactLinkNote').textContent.includes('옛 결과물에 대한 보고 1개(표현 수채화)')`), '옛 결과물에 대한 보고');
    assert.equal(await badge(ids[1]), '', '새 글에는 붙이지 않는다');
    // [글 복사]
    await send('Browser.grantPermissions', { origin: U, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await hostClick('#artifactHead .btn', '글 복사');
    await waitFor(() => hostEval(`document.getElementById('status').textContent.includes('재료 글과 본문을 복사했습니다')`), '복사');
    // Windows 의 클립보드는 읽을 때 줄바꿈을 CRLF 로 돌려준다. 쓴 글은 LF 다
    const copied = (await hostEval(`navigator.clipboard.readText()`)).replace(/\r\n/g, '\n');
    const fromAi = await mcp('read_artifact', { document: doc, artifact: fin.artifact });
    // MCP 는 영어 머리로 적고(rawdev 2026-11-30) 한국어 화면의 복사는 같은 모양을 한국어 머리로 적는다
    const fromAiKo = fromAi.slice(fromAi.indexOf('Material text\n')).replace(/^Material text\n/, '재료 글\n').replace('\n\nBody\n', '\n\n본문\n');
    assert.equal(copied, fromAiKo, 'MCP read_artifact 의 재료 글과 본문과 같다');
    assert.match(copied, /^재료 글\n[\s\S]*\n\n본문\n새 글 하나\.\n\n새 글 둘\.$/);
    // 복사가 막히면 알린다
    await hostEval(`navigator.clipboard.writeText = () => Promise.reject(new Error('막힘')); true`);
    await hostClick('#artifactHead .btn', '글 복사');
    await waitFor(() => hostEval(`document.getElementById('status').textContent.includes('복사하지 못했습니다')`), '복사 실패 알림');
    await hostEval(`delete navigator.clipboard.writeText; true`);
    await openSidePanel('memo');
  });

  // G 단계(032 31.2절): 결제 안내와 제조사가 보낸 글은 사람의 기본 화면에만 보인다.
  await step('결제가 필요하다는 거절은 기본 화면에 [결제 화면 열기](https, 새 창)와 "제조사가 보낸 글(AI 에게는 보이지 않음)" 으로 보이고, AI 의 응답에는 주소와 그 글이 없다', async () => {
    const PAY = 'https://pay.example.test/top-up';
    await linkCmd({ nextSend: { kind: 'error', error: 'PAYMENT_REQUIRED', message: '크레딧이 모자랍니다(시험)', payment: { reason: 'credits_exhausted', url: PAY } } });
    const text = await mcp('send_artifact', { document: doc, request_id: `ai-${(reqNo += 1)}`, artifact: linkState.artifact });
    assert.doesNotMatch(text, /pay\.example\.test|크레딧이 모자랍니다/, 'AI 의 응답에는 결제 주소와 제조사의 글이 없다');
    const r = JSON.parse(text);
    assert.equal(r.transmission.reason, 'PAYMENT_REQUIRED', text);
    const sel = `#linkView [data-transmission="${r.transmission.id}"]`;
    await waitFor(() => hostEval(`!!document.querySelector('${sel} [data-payment-link]')`), '결제 화면 열기');
    const a = await hostEval(`(() => { const a = document.querySelector('${sel} [data-payment-link]'); return [a.textContent, a.getAttribute('href'), a.getAttribute('target'), a.getAttribute('rel')]; })()`);
    assert.deepEqual(a, ['결제 화면 열기', PAY, '_blank', 'noopener noreferrer']);
    const shown = await hostEval(`document.querySelector('${sel}').textContent`);
    assert.match(shown, /결제가 필요합니다\(크레딧을 다 씀\)/);
    assert.match(shown, /제조사가 보낸 글\(AI 에게는 보이지 않음\): 크레딧이 모자랍니다\(시험\)/);
    await shot('26-결제-안내');
  });

  await step('기본 화면에서 개념 인스턴스로 돌아오면 숨겨 둔 플러그인 화면이 다시 보이고 그 화면이 그린 기준을 받는다', async () => {
    const p = JSON.parse(await mcp('propose_switch', { document: doc, request_id: `ai-${(reqNo += 1)}`, base_revision: await lastRev(), to: 'p1' }));
    assert.equal(p.ok, true, JSON.stringify(p));
    await waitFor(() => hostEval(`document.getElementById('band').textContent.includes('옮기자고 합니다')`), '띠');
    await waitFor(async () => hostEval(`drawnRev === ${JSON.stringify(await lastRev())}`), '기본 화면을 다시 그림');
    await hostClick('#band button', '옮기기');
    await waitFor(() => hostEval(`document.getElementById('editing').textContent === '지금: Story List(p1)'`), '돌아옴');
    await waitFor(() => hostEval(`screenKind === 'plugin' && document.getElementById('linkView').hidden && !document.getElementById('view').hidden`), '플러그인 화면');
    await waitFor(() => drawnOn('p1'), '처음 이야기의 화면');
  });

  // Sol E 리뷰 F1~F3 의 반례를 그대로 돌려 고친 뒤의 모습을 확인한다(records/reviews/review032_e_sol.md).
  await step('Sol E F1: 키 없이 조각만 알린 보고도 확정 대응으로 결과물 탭의 장면 옆에 나온다', async () => {
    const move = JSON.parse(await mcp('propose_switch', { document: doc, request_id: `ai-${(reqNo += 1)}`, base_revision: await lastRev(), to: linkState.inst }));
    assert.equal(move.ok, true, JSON.stringify(move));
    await waitFor(async () => hostEval(`drawnRev === ${JSON.stringify(await lastRev())}`), '다시 그리기');
    await hostClick('#band button', '옮기기');
    await waitFor(() => hostEval(`screenKind === 'link' && !!document.querySelector('#linkView .link-screen')`), '기본 화면');
    const before = await linkOf(linkState.inst);
    const mapping = before.representations[0].mapping.find((m) => m.kind !== 'candidate' && m.keys.some((k) => k.key === linkState.scenes[0]));
    const edited = await linkCmd({ edit: { externalId: linkState.rep.externalId, change: { kind: 'comment', piece: mapping.pieces[0] } } });
    const observed = JSON.parse(await mcp('observe_representation', { document: doc, representation: linkState.rep.id }));
    assert.equal(observed.ok, true, JSON.stringify(observed));
    const read = await linkOf(linkState.inst);
    const report = read.representations[0].reports.find((p) => p.vendorId === edited.report.id);
    assert.deepEqual(report.keys, []);
    assert.deepEqual(report.pieces, [mapping.pieces[0]]);
    assert.equal(read.transmissions.find((t) => t.id === report.basis).artifact, linkState.artifact);
    const scoped = JSON.parse(await mcp('read_reports', { document: doc, scene: linkState.scenes[0] }));
    assert.ok(scoped.representations[0].reports.some((p) => p.id === report.id), '코어의 장면 범위 읽기에도 나온다');
    const badge = (key) => hostEval(`document.querySelector('.scene-links[data-key="${key}"]')?.textContent ?? ''`);
    await openSidePanel('artifact');
    await hostEval(`(() => { const s = document.querySelector('#artifactHead select'); s.value = ${JSON.stringify(linkState.artifact)}; s.dispatchEvent(new Event('change')); return true; })()`);
    await waitFor(async () => (await badge(linkState.scenes[0])).includes('처리하지 않은 보고 1'), '조각으로 찾은 장면');
    assert.ok(!(await hostEval(`document.getElementById('artifactLinkNote').textContent`)).includes('장면을 모르는 것'), '장면 모름으로 두지 않는다');
    await openSidePanel('memo');
  });

  await step('Sol E F2: 보고 처리 이유의 초안은 작업마다 따로 두고, 다른 작업의 같은 보고 id 에 옮겨 가지 않는다', async () => {
    const current = await linkOf(linkState.inst);
    const report = current.representations[0].reports.find((p) => p.keys.length > 0);
    assert.ok(report);
    const reasonSel = (id) => JSON.stringify(`#linkView [data-reason="${id}"]`);
    if (!(await hostEval(`!!document.querySelector(${reasonSel(report.id)})`))) await hostClick(`#linkView [data-toggle="${linkState.rep.id}"]`);
    const reasonA = 'A 작업에만 해당하는 처리 이유';
    await hostEval(`(() => { const e = document.querySelector(${reasonSel(report.id)}); e.value = ${JSON.stringify(reasonA)}; e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    // create_document 는 시작할 작업을 연다. 사람이 선택창에서 고른 것처럼 사람 키로 고른다(032 2.4절 5번)
    const opened = JSON.parse(await mcp('create_document', { title: '독립 작업 B', plugin: 'aic.story' }));
    const chosen = await (await fetch(`${U}/api/starts/${opened.start}/choose`, { method: 'POST', headers: H(keys.human), body: JSON.stringify({ title: opened.title }) })).json();
    const made = { documentId: chosen.start?.document, revision: chosen.start?.revision };
    const d = made.documentId;
    assert.ok(d, JSON.stringify(made));
    const apiB = async (suffix, body) => (await fetch(`${U}/api/documents/${d}${suffix}`, { method: body ? 'POST' : 'GET', headers: H(keys.human), ...(body ? { body: JSON.stringify(body) } : {}) })).json();
    const row = JSON.parse(await mcp('apply_operation', { document: d, request_id: `ai-${(reqNo += 1)}`, base_revision: made.revision, steps: [{ op: 'row.add', as: '$s', input: { list: 'scene', lines: ['B만의 장면'] } }] }));
    assert.equal(row.ok, true, JSON.stringify(row));
    const begun = await mcp('begin_generation', { document: d, request_id: `gen-${(reqNo += 1)}`, base_revision: row.revision, scope: [row.ids.$s] });
    const generation = JSON.parse(begun.slice(0, begun.indexOf('\n\nMaterial text\n'))).generation;
    const artifact = JSON.parse(await mcp('finish_generation', { document: d, generation, body: `<<${row.ids.$s}>>\nB의 글` }));
    assert.equal(artifact.ok, true, JSON.stringify(artifact));
    const add = JSON.parse(await mcp('add_instance', { document: d, request_id: `ai-${(reqNo += 1)}`, base_revision: (await apiB('/instances')).latest, connection: 'picture-tool' }));
    assert.equal(add.ok, true, JSON.stringify(add));
    const p = JSON.parse(await mcp('propose_switch', { document: d, request_id: `ai-${(reqNo += 1)}`, base_revision: add.revision, to: add.instance }));
    assert.equal(p.ok, true, JSON.stringify(p));
    const switched = await apiB('/switch', { requestId: `human-${(reqNo += 1)}`, base: (await apiB('/instances')).latest, proposal: p.proposal.id, action: 'agree' });
    assert.equal(switched.ok, true, JSON.stringify(switched));
    const sent = JSON.parse(await mcp('send_artifact', { document: d, request_id: `ai-${(reqNo += 1)}`, artifact: artifact.artifact }));
    assert.equal(sent.ok, true, JSON.stringify(sent));
    // B 에도 같은 보고 id 가 생기게 보고를 그만큼 만든다
    for (let i = 0; i < Number(report.id.slice(2)); i++) await linkCmd({ edit: { externalId: sent.transmission.representation.externalId, change: { kind: 'comment', key: row.ids.$s } } });
    const observed = JSON.parse(await mcp('observe_representation', { document: d, representation: sent.transmission.representation.id }));
    assert.equal(observed.ok, true, JSON.stringify(observed));
    // 위쪽 줄의 작업 고르기는 select 가 아니라 작업 목록이다(032 35.2절). 목록의 줄이 부르는 openWork 를 바로 부른다
    const pick = (id) => hostEval(`(() => { openWork(${JSON.stringify(id)}); return true; })()`);
    await hostEval('refreshDocuments()');
    await pick(d);
    await waitFor(() => hostEval(`documentId === ${JSON.stringify(d)} && linkState?.link?.revision?.length > 0 && !!document.querySelector('#linkView .link-screen')`), 'B 기본 화면');
    if (!(await hostEval(`!!document.querySelector(${reasonSel(report.id)})`))) await hostClick(`#linkView [data-toggle="${sent.transmission.representation.id}"]`);
    assert.equal(await hostEval(`document.querySelector(${reasonSel(report.id)}).value`), '', 'B 의 칸은 비어 있다');
    const reasonB = 'B 에서 적은 이유';
    await hostEval(`(() => { const e = document.querySelector(${reasonSel(report.id)}); e.value = ${JSON.stringify(reasonB)}; e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await hostClick(`#linkView [data-report="${report.id}"] [data-outcome="ignored"]`);
    await waitFor(async () => (await apiB(`/link/${add.instance}`)).representations[0].settled.reports.some((x) => x.id === report.id), 'B 처리 저장');
    const stored = (await apiB(`/link/${add.instance}`)).representations[0].settled.reports.find((x) => x.id === report.id);
    assert.equal(stored.settlement.reason, reasonB);
    await pick(doc);
    await waitFor(() => hostEval(`documentId === ${JSON.stringify(doc)} && !!document.querySelector(${reasonSel(report.id)})`), 'A 로 돌아옴, 펼침 유지');
    assert.equal(await hostEval(`document.querySelector(${reasonSel(report.id)}).value`), reasonA, 'A 의 초안은 A 에 남아 있다');
    const stillOpen = (await linkOf(linkState.inst)).representations[0].reports.some((x) => x.id === report.id);
    assert.ok(stillOpen, 'A 의 보고는 처리되지 않았다');
  });

  await step('Sol E F3: 보기를 닫거나 다른 보기를 고르면 앞서 보낸 느린 보기 요청은 버린다', async () => {
    const mainSession = frameSession;
    const concepts = (await instancesOf()).instances.filter((i) => i.kind === 'concept');
    assert.ok(concepts.length >= 2);
    const [first, slow] = [concepts[0].id, concepts[1].id];
    const hold = (target) => hostEval(`(() => { globalThis.keepFetch = globalThis.keepFetch ?? window.fetch; globalThis.held = false; globalThis.gate = new Promise((r) => (globalThis.release = r)); window.fetch = async (...a) => { const res = await keepFetch(...a); if (String(a[0]).includes('/screen?instance=${slow}')) { held = true; await gate; } return res; }; globalThis.pending = openView(${JSON.stringify(target)}); return true; })()`);
    // 닫기 뒤에 도착한 응답
    await hostEval(`openView(${JSON.stringify(first)})`);
    await waitFor(() => hostEval('viewFrameReady'), '첫 보기');
    await hold(slow);
    await waitFor(() => hostEval('held'), '늦출 보기 응답');
    await hostClick('#viewHead button', '닫기');
    assert.equal(await hostEval('viewInstance'), null);
    await hostEval('release(); true');
    await hostEval('pending');
    assert.equal(await hostEval('viewInstance'), null, '닫은 보기를 옛 응답이 다시 열지 않는다');
    // 느린 요청 뒤에 고른 보기가 이긴다
    await hold(slow);
    await waitFor(() => hostEval('held'), '늦출 보기 응답 2');
    await hostEval(`openView(${JSON.stringify(first)})`);
    assert.equal(await hostEval('viewInstance?.id'), first);
    await hostEval('release(); true');
    await hostEval('pending');
    assert.equal(await hostEval('viewInstance?.id'), first, '나중에 고른 보기를 앞 요청이 덮지 않는다');
    await hostEval('window.fetch = keepFetch; closeView(); true');
    frameSession = mainSession;
  });

  // 기다림 상자(032 22절 4번) 단계는 지웠다. 그 단계는 사람이 고른 옮기기가 AI 의 확인을 기다리는 제안(waiting_ai)으로 상자를 열었는데,
  // 사람의 옮기기는 이제 바로 옮겨져(032 3.4절, rawdev 2026-11-22) 그 제안이 생기지 않는다. 상자는 AI 가 커서를 쥐었을 때 열리고, 그것은
  // 커서를 켠 코어로 tests/browser/tips.check.mjs 가 본다. 이 시험의 코어는 커서를 껐다

  await step('화면 코드에 오류가 나지 않았다', async () => {
    assert.deepEqual(problems, []);
  });

  await shot('08-끝');
} catch (e) {
  exitCode = 1;
  console.log(`중단: ${e.stack}`);
  await shot('중단').catch(() => {});
} finally {
  console.log(`\n${results.filter((r) => r.startsWith('통과')).length} 통과, ${results.filter((r) => r.startsWith('실패')).length} 실패. 화면 사진: ${shots}`);
  ws.close();
  finish();
}
