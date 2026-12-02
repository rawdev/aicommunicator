// 작업 트리 화면을 실제 브라우저로 끝까지 돌려 본다(tests/browser/screen.check.mjs 와 같은 방식). npm test 에는 넣지 않는다.
//   node packages/plugin-plan/dev/screen.check.mjs
// AIC_CORE=main 을 주면 dev/serve.ts 대신 실제 코어 프로그램(main.ts)으로 돌린다.
// Edge 나 Chrome 이 필요하다. 다른 곳에 있으면 AIC_BROWSER 에 경로를 적는다. 화면 사진은 AIC_SHOTS 폴더에 남긴다(절대 경로로 준다).
// 녹화와 재생 순서(032 39절)도 본다: 녹화하고, AI 가 쓴 재생 순서를 <img> 로 재생하고, 움직이는 SVG 를 저장해 보통 페이지의 <img> 로 연다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

/** 브라우저가 찍은 PNG(8비트 RGB 나 RGBA, 줄 엇갈림 없음)의 픽셀. 움직이는 그림의 한 부분을 견줄 때 쓴다(마인드맵의 check 와 같다). */
function screenPixels(png) {
  let at = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const parts = [];
  while (at < png.length) {
    const len = png.readUInt32BE(at);
    const kind = png.toString('latin1', at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + len);
    if (kind === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      channels = body[9] === 2 ? 3 : body[9] === 6 ? 4 : 0;
      if (body[8] !== 8 || !channels || body[12] !== 0) throw new Error(`읽지 못하는 PNG 다(bit ${body[8]}, color ${body[9]}, interlace ${body[12]})`);
    } else if (kind === 'IDAT') parts.push(body);
    at += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(parts));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x += 1) {
      const a = x >= channels ? pixels[y * stride + x - channels] : 0;
      const b = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? pixels[(y - 1) * stride + x - channels] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      pixels[y * stride + x] = (line[x] + add) & 255;
    }
  }
  return { width, height, channels, pixels };
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
// 스토리 화면 확인(4399, 디버그 4400)과 함께 돌아도 겹치지 않는 포트
const PORT = Number(process.env.AIC_PORT ?? 4386);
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-plan-screen-'));
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(shots, { recursive: true });
const data = path.join(tmp, 'data');
// 화면에서 저장한 움직이는 SVG 가 내려오는 곳
const downloads = path.join(tmp, 'downloads');
fs.mkdirSync(downloads, { recursive: true });
// AIC_CORE=main 이면 실제 코어 프로그램(main.ts)으로 돌린다. 그 코어는 plugin-* 를 모두 올린다(034 5절)
const MAIN = process.env.AIC_CORE === 'main';
const coreArgs = MAIN ? ['packages/core/src/main.ts', '--port', String(PORT), '--data', data] : ['packages/plugin-plan/dev/serve.ts', '--port', String(PORT), '--data', data];
const core = spawn(process.execPath, ['--import', 'tsx', ...coreArgs], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, '--window-size=1400,1000', 'about:blank'], { stdio: 'ignore' });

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

await waitFor(() => fs.existsSync(path.join(data, 'keys.json')), '코어', 60000);
await waitFor(async () => (await fetch(`${U}/`)).ok, '코어 응답', 30000);
const keys = JSON.parse(fs.readFileSync(path.join(data, 'keys.json'), 'utf8'));
const H = (k) => ({ authorization: `Bearer ${k}`, 'content-type': 'application/json' });
let doc;
let reqNo = 0;
const concept = async (key = keys.human) => (await fetch(`${U}/api/documents/${doc}/concept`, { headers: H(key) })).json();
const takeCursor = async () => {
  const back = await (await fetch(`${U}/api/documents/${doc}/cursor`, { method: 'POST', headers: H(keys.human), body: JSON.stringify({ action: 'take' }) })).json();
  assert.notEqual(back.ok, false, JSON.stringify(back));
};
async function aiOp(steps, opts = {}) {
  const base = (await concept(keys.ai)).base;
  const r = await (await fetch(`${U}/api/documents/${doc}/operations`, { method: 'POST', headers: H(keys.ai), body: JSON.stringify({ requestId: `ai-${(reqNo += 1)}`, base, steps }) })).json();
  assert.equal(r.ok, true, JSON.stringify(r));
  // AI 의 개념 쓰기는 커서를 쥔다(032 33절). 사람이 [가져오기] 를 누른 것처럼 돌려받아야 화면에서 고칠 수 있다
  if (!opts.keepCursor) await takeCursor();
  return r;
}
const bodyOf = async (key) => {
  const c = await concept(key);
  return c.withOthers ?? c.body;
};
const taskOf = async (id) => (await bodyOf()).tasks.find((t) => t.id === id);

/** AI 의 MCP 호출. 선택 읽기(read_selection)는 MCP 도구로만 한다. */
let mcpSession = null;
let mcpId = 0;
async function mcp(tool, args) {
  const headers = { ...H(keys.ai), accept: 'application/json, text/event-stream' };
  if (!mcpSession) {
    const init = await fetch(`${U}/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpId, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'plan-screen-check', version: '1' } } }),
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
await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true });
await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });

async function frameEval(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, frameSession);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function hostEval(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function frameOffset() {
  return hostEval(`(() => { const b = document.getElementById('view').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
}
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
const type = (text) => send('Input.insertText', { text });
async function press(key) {
  const code = { Enter: 13, Escape: 27 }[key];
  const common = { key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code };
  // 키를 누를 때 화면이 눌린 버튼을 다시 그리면, 브라우저가 키를 뗀 것에 답하지 않을 때가 있다(⋯ 메뉴를 Esc 로 닫을 때).
  // 화면은 누를 때 이미 처리했으므로 2초까지만 기다린다
  const key1 = (params) => Promise.race([send('Input.dispatchKeyEvent', params), sleep(2000)]);
  await key1({ type: 'rawKeyDown', ...common });
  if (key === 'Enter') await key1({ type: 'char', text: '\r', ...common });
  await key1({ type: 'keyUp', ...common });
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(r.data, 'base64'));
}
const settled = () => waitFor(() => frameEval(`!committing && !inflight && !queued`), '화면이 가라앉기');
const hasField = () => frameEval(`!!document.querySelector('[data-field]')`);
// 가지의 ⋯ 메뉴를 열고 그 안의 항목을 누른다
async function menu(taskId, item) {
  await click(`[data-task="${taskId}"] .more`);
  await waitFor(() => frameEval(`!!document.querySelector('[data-task="${taskId}"] .menu')`), '메뉴');
  await click(`[data-task="${taskId}"] .menu .menu-item`, item);
}
const historyDot = () => frameEval(`!!document.querySelector('.icon-btn[aria-controls=side] .dot')`);

async function step(name, fn) {
  try {
    await settled();
    await fn();
    results.push(`통과  ${name}`);
    console.log(`통과  ${name}`);
  } catch (e) {
    exitCode = 1;
    const shown = await frameEval(`document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent`).catch(() => '');
    results.push(`실패  ${name}: ${e.message}`);
    console.log(`실패  ${name}: ${e.message}${shown ? ` [화면의 알림: ${shown}]` : ''}`);
    await shot(`실패-${results.length}`).catch(() => {});
  }
}

try {
  // 새 작업은 사람이 시작한다. 코어는 AI 키로 만드는 것을 거절한다
  const docs = await (await fetch(`${U}/api/documents`, { headers: H(keys.human) })).json();
  doc = docs[0]?.id ?? (await (await fetch(`${U}/api/documents`, { method: 'POST', headers: H(keys.human), body: JSON.stringify({ title: '작업 트리 화면 확인', plugin: 'aic.plan' }) })).json()).documentId;
  const seed = await aiOp([
    { op: 'task.add', as: '$목표', input: { title: '개발자들이 개념 화면을 추가하고 공유할 수 있게 한다', aim: '다른 개발자가 자기 작업에 맞는 개념 화면을 만들어 쓰고 나눈다', conditions: '플러그인 계약은 4단계 시험 뒤에 안정 버전으로 약속한다' } },
    { op: 'task.add', as: '$만들기', input: { parent: '$목표', title: '플러그인을 만들 수 있게 한다' } },
    { op: 'task.add', as: '$연결', input: { parent: '$만들기', title: '공통 연결 방식 정리', method: '032 의 계약을 따른다. 이미 정해져 있어서', status: 'doing' } },
    { op: 'task.add', as: '$예제', input: { parent: '$만들기', title: '작은 예제 플러그인 만들기' } },
    { op: 'task.add', as: '$검사', input: { parent: '$만들기', title: '작성자가 스스로 확인할 검사 준비' } },
    { op: 'task.add', as: '$공유', input: { parent: '$목표', title: '플러그인을 공유할 수 있게 한다' } },
    { op: 'task.add', as: '$써보기', input: { parent: '$목표', title: '다른 개발자가 실제로 써 보게 한다' } },
    { op: 'task.add', input: { parent: '$써보기', title: '설치부터 첫 화면까지 확인' } },
    { op: 'question.add', as: '$범위', input: { task: '$공유', text: '공유 범위는 어디까지인가?', why: '배포 공간을 운영할지는 사업 판단이다', impact: '공유 가지 아래의 작업 수와 서버 작업', options: [{ title: '설치 파일을 공유한다', detail: '작업 둘. 서버 없이 시작' }, { title: '검색과 배포 공간까지 제공한다', detail: '서버, 검토 절차, 약관이 더 필요' }], recommend: 0 } },
    { op: 'dep.add', input: { from: '$공유', to: '$만들기', note: '공유할 플러그인이 있어야 한다' } },
  ]);
  const ids = seed.ids;

  // 화면 언어를 영어로 고정한다. 데이터 폴더 없이 켠 코어는 고른 적이 없으면 한국어이고, 데이터 폴더가 있으면 이 컴퓨터의 언어를 따른다.
  // 한국어 화면은 끝에서 따로 본다
  const setLanguage = async (language) => {
    const r = await (await fetch(`${U}/api/settings/language`, { method: 'POST', headers: H(keys.human), body: JSON.stringify({ language }) })).json();
    assert.equal(r.ok, true, JSON.stringify(r));
  };
  await setLanguage('en');
  await send('Page.navigate', { url: `${U}/#key=${keys.human}` });
  await waitFor(() => frameSession, '플러그인 화면', 15000);
  await waitFor(() => frameEval(`document.querySelectorAll('[data-task]').length >= 5`), '첫 그림', 15000);
  await shot('01-처음');

  await step('처음 그림: 목표, 답을 기다리는 질문, 하는 중인 가지가 보이고 조건, 깊은 가지, 바뀐 기록 칸은 접혀 있다', async () => {
    const t = await frameEval(`document.body.innerText`);
    assert.doesNotMatch(t, /플러그인 계약은 4단계 시험 뒤에/, '조건은 접혀 있다');
    assert.ok(await frameEval(`!document.getElementById('side')`), '바뀐 기록 칸은 숨어 있다');
    assert.ok(!(await historyDot()), '처음 그릴 때 있던 기록에는 점이 없다');
    assert.match(t, /Waiting for answer: 공유 범위는 어디까지인가\?/);
    assert.match(t, /In progress: 공통 연결 방식 정리/);
    assert.ok(await frameEval(`!!document.querySelector('[data-question]')`));
    assert.ok(await frameEval(`!document.querySelector('[data-task="${ids.$써보기}"]').closest('.node').querySelector('.children')`), '써보기는 접혀 있다');
    assert.ok(await frameEval(`document.querySelectorAll('.m-add').length >= 5`), 'AI 의 변경에 표시');
    await click('[aria-label="Show aim and conditions"]');
    await waitFor(() => frameEval(`document.body.innerText.includes('플러그인 계약은 4단계 시험 뒤에')`), '조건 펼침');
  });

  await step('그린 기준 알림: 호스트가 화면이 그린 기준을 안다', async () => {
    const base = (await concept()).base;
    await waitFor(() => hostEval(`typeof drawnRev !== 'undefined' && drawnRev === ${JSON.stringify(base)}`), '그린 기준');
  });

  await step('추천 대안을 눌러 답하면 트리에 답이 남고 기다림이 사라진다', async () => {
    await click('.option .btn', 'Choose this');
    await waitFor(async () => (await bodyOf()).questions[0].answer !== null, '답 저장');
    await waitFor(() => frameEval(`document.body.innerText.includes('Answer: 설치 파일을 공유한다')`), '답 보임');
    assert.ok(await frameEval(`!document.body.innerText.includes('Waiting for answer:')`));
    assert.ok(await frameEval(`!!document.querySelector('.question.compact')`), '답한 질문은 한 줄로 접힌다');
    await shot('02-답함');
  });

  await step('이름을 눌러 바꾸고 Enter 로 저장한다. id 는 그대로다', async () => {
    await click(`[data-task="${ids.$예제}"] .title`);
    await waitFor(hasField, '이름 칸');
    await frameEval(`(() => { const t = document.querySelector('[data-field]'); t.setSelectionRange(0, t.value.length); })()`);
    await type('본보기 플러그인 만들기');
    await press('Enter');
    await waitFor(async () => (await taskOf(ids.$예제))?.title === '본보기 플러그인 만들기', '이름 저장');
  });

  await step('⋯ 메뉴는 Esc 로 닫히고, + 아래에 가지 로 아래 가지를 더한다', async () => {
    await click(`[data-task="${ids.$공유}"] .more`);
    await waitFor(() => frameEval(`!!document.querySelector('.menu')`), '메뉴 열림');
    // 브라우저 원격 조작으로 Esc 를 보내면 키를 뗀 것에 답이 오지 않아 뒤의 입력이 모두 멈출 때가 있다(4번에 2번).
    // 화면의 처리기를 그대로 부르도록 화면 안에서 keydown 을 보낸다
    await frameEval(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await waitFor(() => frameEval(`!document.querySelector('.menu')`), '메뉴 닫힘');
    await menu(ids.$공유, '+ Branch below');
    await waitFor(hasField, '새 가지 칸');
    await type('설치 파일 만드는 법 문서');
    await press('Enter');
    await waitFor(async () => (await bodyOf()).tasks.some((t) => t.parent === ids.$공유 && t.title === '설치 파일 만드는 법 문서'), '새 가지');
  });

  await step('상태를 끝남으로 바꾼다', async () => {
    await frameEval(`(() => { const s = document.querySelector('[data-task="${ids.$연결}"] select.status'); s.value = 'done'; s.dispatchEvent(new Event('change')); })()`);
    await waitFor(async () => (await taskOf(ids.$연결))?.status === 'done', '끝남');
  });

  await step('가지를 끌어 다른 가지 가운데에 놓으면 그 아래로 옮겨진다', async () => {
    await send('Input.setInterceptDrags', { enabled: true });
    const grip = await locate(`[data-task="${ids.$검사}"] .grip`);
    const target = await locate(`[data-task="${ids.$써보기}"]`);
    const toPoint = { x: target.x, y: target.top + target.h / 2 };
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
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: grip.x, y: grip.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: grip.x, y: grip.y, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 4; i += 1) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: grip.x, y: grip.y + i * 8, button: 'left', buttons: 1 });
    const dragData = await Promise.race([dragStarted, sleep(3000).then(() => null)]);
    assert.ok(dragData, '끌기가 시작되지 않았다');
    await send('Input.dispatchDragEvent', { type: 'dragEnter', ...toPoint, data: dragData });
    await send('Input.dispatchDragEvent', { type: 'dragOver', ...toPoint, data: dragData });
    await send('Input.dispatchDragEvent', { type: 'drop', ...toPoint, data: dragData });
    await send('Input.setInterceptDrags', { enabled: false });
    await waitFor(async () => (await taskOf(ids.$검사))?.parent === ids.$써보기, '끌어 옮김');
  });

  await step('위로 버튼과 한 단계 위로 빼기', async () => {
    await menu(ids.$검사, 'Move out one level');
    await waitFor(async () => (await taskOf(ids.$검사))?.parent === ids.$목표, '위로 뺌');
  });

  await step('질문을 붙이고, AI 가 정해도 됨 으로 맡긴다', async () => {
    await menu(ids.$써보기, '+ Question');
    await waitFor(hasField, '질문 칸');
    await type('누구에게 먼저 써 보게 할까?');
    await frameEval(`(() => { const t = document.querySelector('[data-field="options"]'); t.focus(); })()`);
    await type('아는 개발자 둘\n공개 모집');
    await click('.question .btn', 'Attach');
    await waitFor(async () => (await bodyOf()).questions.length === 2, '질문');
    await click('.question .btn', 'AI may decide');
    await waitFor(async () => (await bodyOf()).questions.some((q) => q.answer?.delegated), '맡김');
    await waitFor(() => frameEval(`document.body.innerText.includes('AI to decide:')`), '맡김 보임');
    await shot('03-맡김');
  });

  await step('AI 가 바꾸면 접힌 가지에 점이 남고, 기록 아이콘에 점이 찍히며, 칸을 열면 바뀐 기록에 요약이 나온다', async () => {
    await frameEval(`(() => { expanded.delete(${JSON.stringify(ids.$만들기)}); render(); })()`);
    await aiOp([{ op: 'task.update', input: { task: ids.$예제, method: '스토리 플러그인을 본보기로 쓴다. 이미 있어서' } }]);
    await waitFor(() => frameEval(`!!document.querySelector('[data-task="${ids.$만들기}"] [aria-label="Folded part changed"]')`), '접힌 곳 점');
    await waitFor(historyDot, '기록 아이콘의 점');
    await shot('04-접힌-곳');
    await click('.icon-btn[aria-controls=side]');
    // 기록은 한 줄 요약이고, 누르면 바뀐 것이 하나씩 펼쳐진다
    await waitFor(() => frameEval(`(document.querySelector('#side .feed-head')?.innerText ?? '').includes('1 branch edited')`), '바뀐 기록의 요약');
    assert.ok(!(await historyDot()), '칸을 열면 점이 사라진다');
    await click('#side .feed-head');
    await waitFor(() => frameEval(`(document.querySelector('#side .feed-detail')?.innerText ?? '').includes('본보기 플러그인 만들기')`), '펼친 기록');
    await click('.icon-btn[aria-controls=side]');
  });

  await step('접힌 답한 질문을 펼쳐 다시 묻기에 까닭을 적는다', async () => {
    await click('.q-line', '공유 범위는');
    await click('.question .btn', 'Ask again');
    await waitFor(hasField, '까닭 칸');
    await type('상용 배포를 먼저 하기로 바뀜');
    await press('Enter');
    await waitFor(async () => (await bodyOf()).questions.some((q) => q.reopened === '상용 배포를 먼저 하기로 바뀜' && q.answer === null), '다시 물음');
  });

  await step('가지 지우기는 두 번 눌러야 한다', async () => {
    const target = (await bodyOf()).tasks.find((t) => t.title === '설치 파일 만드는 법 문서');
    await click(`[data-task="${target.id}"] .more`);
    await click(`[data-task="${target.id}"] button[aria-label="Remove branch"]`);
    await waitFor(() => frameEval(`document.body.innerText.includes('Remove?')`), '확인');
    assert.ok(await taskOf(target.id));
    await click(`[data-task="${target.id}"] button[aria-label="Remove branch"]`);
    await waitFor(async () => !(await taskOf(target.id)), '지움');
  });

  await step('커서가 AI 에게 있으면 쓰는 버튼이 숨고, 돌려받으면 다시 나온다', async () => {
    await aiOp([{ op: 'task.update', input: { task: ids.$써보기, method: 'AI 가 커서를 쥔 채 고침' } }], { keepCursor: true });
    await waitFor(() => frameEval(`document.body.innerText.includes('Read-only for now') && !document.querySelector('.grip') && !document.querySelector('select.status')`), '읽기만', 15000);
    await shot('05-AI-커서');
    await takeCursor();
    await waitFor(() => frameEval(`!document.body.innerText.includes('Read-only for now') && !!document.querySelector('.grip')`), '다시 고칠 수 있음', 15000);
  });

  await step('가지 줄의 빈 곳을 누르면 아래에 말 칸이 뜨고, 적어서 Enter 를 누르면 고른 것과 말이 AI 에게 간다', async () => {
    const quickShown = () => frameEval(`!document.getElementById('quickTalk').hidden`);
    assert.ok(!(await quickShown()), '고른 것이 없으면 말 칸이 없다');
    // 이름이 아닌 줄의 빈 곳을 누른다
    const row = await locate(`[data-task="${ids.$공유}"]`);
    await clickAt(row.left + row.w * 0.75, row.y);
    await waitFor(quickShown, '말 칸이 뜸');
    assert.ok(await frameEval(`document.querySelector('[data-task="${ids.$공유}"]').classList.contains('picked')`), '고른 가지에 표시');
    assert.ok(!(await hasField()), '이름 칸이 열리지 않는다');
    // 말 칸은 아래가 아니라 목표 칸 바로 아래, 트리 위에 뜬다(rawdev 2026-11-25 "상단에 둬"). 누른 줄은 제자리에 남는다
    const place = await frameEval(`(() => { const q = document.getElementById('quickTalk').getBoundingClientRect(); const goal = document.querySelector('section[aria-label="Goal"]').getBoundingClientRect(); const tree = document.querySelector('[data-task="${ids.$목표}"]').getBoundingClientRect(); return { q: q.top, goal: goal.bottom, tree: tree.top }; })()`);
    assert.ok(place.q >= place.goal && place.q < place.tree, `말 칸 위치 ${JSON.stringify(place)}`);
    // 화면을 더 내릴 수 없을 만큼 짧으면 그만큼 밀린다
    const moved = await locate(`[data-task="${ids.$공유}"]`);
    const room = await frameEval(`document.documentElement.scrollHeight - innerHeight - scrollY`);
    assert.ok(Math.abs(moved.y - row.y) <= 2 || room <= 1, `누른 줄이 ${moved.y - row.y}px 움직였다(더 내릴 수 있는 곳 ${room}px)`);
    // 아래로 내려 읽어도 말 칸은 화면 맨 위에 남는다
    // 트리가 짧아 거의 내려가지 않으므로 이 확인 동안만 트리 칸 안에 빈 곳을 더한다(sticky 는 부모의 padding 안으로는 따라가지 않는다)
    await frameEval(`(() => { const d = document.createElement('div'); d.id = 'checkSpacer'; d.style.height = '2000px'; document.getElementById('main').append(d); window.scrollTo(0, 1500); })()`);
    await sleep(100);
    const stuck = await frameEval(`(() => { const r = document.getElementById('quickTalk').getBoundingClientRect(); return { top: r.top, scrolled: window.scrollY }; })()`);
    assert.ok(stuck.scrolled > 500 && stuck.top >= 0 && stuck.top < 20, `내려도 위에 남는다 ${JSON.stringify(stuck)}`);
    await shot('06-내려도-위에');
    await frameEval(`(() => { document.getElementById('checkSpacer')?.remove(); window.scrollTo(0, 0); })()`);
    // 고르기만 해도 AI 가 읽는다
    await waitFor(async () => /보내지 않음/.test(await mcp('read_selection', { document: doc })), '고르기만 한 것');
    await shot('06-고름');
    await click('#quickSaid');
    await type('이 가지를 둘로 나눠 줘');
    await press('Enter');
    await waitFor(() => frameEval(`document.getElementById('quickSaid').value === ''`), '보낸 뒤 칸이 비워짐');
    const read = await mcp('read_selection', { document: doc });
    assert.match(read, /이 가지를 둘로 나눠 줘/);
    assert.match(read, /Selected branches \(1\):\n- \(t\d+\) 플러그인을 공유할 수 있게 한다: path /);
    // 같은 가지를 다시 누르면 풀리고 말 칸이 사라진다. 보낸 뒤 화면이 다시 그려져 줄의 위치가 바뀌므로 다시 찾는다
    const blank = async (taskId) => { const r = await locate(`[data-task="${taskId}"]`); return { x: r.left + r.w * 0.75, y: r.y }; };
    let at = await blank(ids.$공유);
    await clickAt(at.x, at.y);
    await waitFor(async () => !(await quickShown()), '말 칸이 사라짐');
    // Ctrl 을 누른 채 둘을 고르면 둘이 함께 고른 것이 되고, Esc 로 푼다
    at = await blank(ids.$공유);
    await clickAt(at.x, at.y);
    await waitFor(quickShown, '다시 고름');
    const other = await blank(ids.$써보기);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: other.x, y: other.y, button: 'left', clickCount: 1, modifiers: 2 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: other.x, y: other.y, button: 'left', clickCount: 1, modifiers: 2 });
    await waitFor(() => frameEval(`document.querySelectorAll('.task.picked').length === 2 && document.getElementById('quickWhat').textContent === '2 selected'`), '둘을 고름');
    await frameEval(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await waitFor(async () => !(await quickShown()) && (await frameEval(`!document.querySelector('.task.picked')`)), 'Esc 로 풂');
  });

  // 녹화, AI 가 다듬은 재생 순서, 움직이는 SVG(032 39절). 사람의 일은 화면을 눌러서 하고, AI 의 일은 코어 API 와 MCP 로 한다
  const make = ids.$만들기;
  const tryout = ids.$써보기;
  await step('녹화를 켜고 펴고 초점을 맞추고 접은 뒤 끝내면 코어에 녹화가 남고, 그 녹화를 가리켜 말하면 read_selection 이 시각과 한 일을 읽는다', async () => {
    // 앞 단계에서 "플러그인을 만들 수 있게 한다" 는 접혀 있다
    assert.ok(await frameEval(`!document.querySelector('[data-task="${make}"]').closest('.node').querySelector('.children')`), '만들기는 접혀 있다');
    await click('.icon-btn[aria-label="Record what you expand, collapse and focus"]');
    await waitFor(() => frameEval(`!!document.getElementById('recBar') && document.querySelectorAll('.rec-focus-btn').length > 0`), '녹화 띠와 초점 아이콘');
    await sleep(400);
    await click(`[data-task="${make}"] .toggle`);
    await waitFor(() => frameEval(`!!document.querySelector('[data-task="${make}"]').closest('.node').querySelector('.children')`), '펼침');
    await sleep(500);
    await click(`[data-task="${make}"] .rec-focus-btn`);
    await waitFor(() => frameEval(`document.querySelector('[data-node="${make}"]').classList.contains('rec-focus')`), '초점을 맞춘 가지가 보임');
    // 오른쪽 아래의 작은 그림이 읽혔다
    await waitFor(() => frameEval(`(() => { const i = document.querySelector('#recPreview img'); return !!i && i.complete && i.naturalWidth === 1280; })()`), '녹화하는 화면의 그림');
    await shot('08-녹화-중');
    await sleep(500);
    await click(`[data-task="${make}"] .toggle`);
    await waitFor(() => frameEval(`!document.querySelector('[data-task="${make}"]').closest('.node').querySelector('.children')`), '접음');
    await sleep(300);
    await click('#recBar .icon-btn[aria-label="Show the whole outline"]');
    await sleep(300);
    await click('.icon-btn[aria-label="Stop recording"]');
    const rec = await waitFor(async () => (await bodyOf()).recordings?.[0], '코어에 남은 녹화');
    assert.equal(rec.id, 'rec1');
    assert.deepEqual(rec.recording.events.map((e) => `${e.do}${e.node ? ` ${e.node}` : ''}`), [`unfold ${make}`, 'view', `fold ${make}`, 'view']);
    const ats = rec.recording.events.map((e) => e.at);
    assert.ok(ats.every((a, i) => i === 0 || a >= ats[i - 1]) && ats[0] > 200 && ats.at(-1) < 20000, JSON.stringify(ats));
    assert.ok(rec.recording.events[1].box.w > 0 && rec.recording.events[3].box.h > rec.recording.events[1].box.h, JSON.stringify(rec.recording.events));
    // 끝낸 녹화가 고른 것이 되어 위쪽 말 칸이 뜬다
    await waitFor(() => frameEval(`!document.getElementById('quickTalk').hidden && document.getElementById('quickWhat').textContent === 'Recording (rec1) Recording 1'`), '녹화를 가리키는 말 칸');
    assert.ok(await frameEval(`!document.getElementById('recBar') && !document.querySelector('.rec-focus-btn')`), '녹화 띠가 사라짐');
    await click('#quickSaid');
    await type('부드럽게 이어지게 다듬어 줘');
    await press('Enter');
    await waitFor(() => frameEval(`document.getElementById('quickSaid').value === ''`), '보낸 뒤 칸이 비워짐');
    const read = await mcp('read_selection', { document: doc });
    assert.match(read, /부드럽게 이어지게 다듬어 줘/);
    assert.match(read, /Selected recordings \(1\)\. The person recorded these on the screen/);
    assert.match(read, /at [\d.]+s unfold \(t2\) 플러그인을 만들 수 있게 한다\n {2}at [\d.]+s view box [^\n]*\(whole branches inside: \(t2\) 플러그인을 만들 수 있게 한다/);
    assert.match(read, /at [\d.]+s fold \(t2\) 플러그인을 만들 수 있게 한다\n {2}at [\d.]+s view box [^\n]*\(everything shown at that moment is inside\)/);
    await frameEval(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await waitFor(() => frameEval(`document.getElementById('quickTalk').hidden`), '고른 것을 풂');
  });

  let movingSvg = null;
  // 그림 부분만 잘라 찍지 않고 화면 전체를 찍어 그 부분의 픽셀을 견준다(마인드맵의 check 와 같은 방법). by 는 찍을 탭의 send 다
  const shootArea = async (b, by = send) => {
    const raw = Buffer.from((await by('Page.captureScreenshot', { format: 'png' })).data, 'base64');
    const png = screenPixels(raw);
    const [x0, y0, w, h] = [Math.round(b.x), Math.round(b.y), Math.floor(b.w), Math.floor(b.h)];
    const n = png.channels;
    const out = Buffer.alloc(w * h * n);
    for (let y = 0; y < h; y += 1) png.pixels.copy(out, y * w * n, ((y0 + y) * png.width + x0) * n, ((y0 + y) * png.width + x0 + w) * n);
    return { hash: createHash('sha256').update(out).digest('hex'), full: raw };
  };
  await step('AI 가 쓴 재생 순서를 재생 칸에서 재생하면 실제 브라우저의 <img> 안에서 처음 모습에서 끝 모습으로 움직이고 끝에서 멈추며, 다시 재생하면 처음부터 돈다', async () => {
    const r = await aiOp([{
      op: 'sequence.add',
      as: '$sq',
      input: {
        name: '만들기 먼저',
        start: { folded: [make, tryout], view: 'all' },
        steps: [
          { do: 'wait', seconds: 1.5 },
          { do: 'view', target: { node: make }, seconds: 0.8 },
          { do: 'unfold', node: make, together: true },
          { do: 'wait', seconds: 0.5 },
          { do: 'view', target: 'all', seconds: 0.8 },
          { do: 'unfold', node: tryout, together: true },
        ],
      },
    }]);
    assert.match(r.summary, /Wrote playback sequence \(sq1\) "만들기 먼저": 6 steps, 3\.6 s, plays once\./);
    // AI 가 쓰는 동안 화면은 읽기만 하는 줄을 위에 보였다가 커서를 돌려받으면 거둔다. 줄이 빠져 버튼이 움직인 뒤에 누른다
    await waitFor(() => frameEval(`!document.body.innerText.includes('Read-only for now') && !!document.querySelector('.grip')`), '다시 고칠 수 있음', 15000);
    await settled();
    await click('.icon-btn[aria-controls="play"]');
    await waitFor(() => frameEval(`!!document.querySelector('#play .play-name')`), '재생 칸');
    await click('#play .play-name', '(sq1)');
    await waitFor(() => frameEval(`!!document.querySelector('#play [data-play="sq1"] [data-step]')`), '단계 목록');
    assert.deepEqual(await frameEval(`[...document.querySelectorAll('#play [data-play="sq1"] [data-step] .step-text')].map((e) => e.textContent)`),
      ['1. Wait', '2. Show 플러그인을 만들 수 있게 한다 and below', '3. Expand 플러그인을 만들 수 있게 한다 (with the step before)', '4. Wait', '5. Show everything', '6. Expand 다른 개발자가 실제로 써 보게 한다 (with the step before)']);
    await shot('09-재생-칸');
    const imgBox = async () => {
      const off = await frameOffset();
      const b = await frameEval(`(() => { const i = document.querySelector('#player img'); if (!i || !i.complete || !i.naturalWidth) return null; const r = i.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, nw: i.naturalWidth, nh: i.naturalHeight, src: i.getAttribute('src') }; })()`);
      return b ? { ...b, x: b.x + off.x, y: b.y + off.y } : null;
    };
    await click('#play [data-play="sq1"] .btn', 'Play');
    const box = await waitFor(imgBox, '미리보기 그림이 읽힘');
    assert.deepEqual([box.nw, box.nh], [1280, 720]);
    const first = await shootArea(box);
    await sleep(4300);
    const end = await shootArea(box);
    assert.notEqual(first.hash, end.hash, '처음 모습과 끝 모습이 다르다(움직였다)');
    assert.equal((await shootArea(box)).hash, end.hash, '끝난 뒤에는 마지막 모습에서 멈춘다');
    fs.writeFileSync(path.join(shots, '10-재생-처음.png'), first.full);
    fs.writeFileSync(path.join(shots, '11-재생-끝.png'), end.full);
    // 다시 재생하면 처음 모습(1.5초 동안 멈춰 있다)으로 돌아간다
    await click('#player .btn', 'Play again');
    const again = await waitFor(async () => { const b = await imgBox(); return b && b.src !== box.src ? b : null; }, '새 그림으로 바뀜');
    // 새 그림이 읽혀도 칠해지기까지 조금 걸릴 수 있다(한 번 실패한 적이 있다). 처음 1.5초는 멈춘 모습이니 그 안에서 몇 번 다시 찍는다
    await waitFor(async () => (await shootArea(again)).hash === first.hash, '다시 재생하면 처음부터 돈다', 1200);
    movingSvg = decodeURIComponent(again.src.replace(/^data:image\/svg\+xml;run=\d+;charset=utf-8,/, ''));
    assert.match(movingSvg, /^<svg[^>]* width="1280" height="720"/);
    assert.doesNotMatch(movingSvg, /<script/);
    await click('#player .btn', 'Close');
    await waitFor(() => frameEval(`document.getElementById('player').hidden`), '미리보기가 닫힘');
  });

  let savedFile = null;
  await step('움직이는 SVG 를 저장하면 미리보기와 같은 글의 파일이 목표와 재생 순서의 이름으로 내려온다', async () => {
    const caps = await hostEval('METHODS.capabilities()');
    assert.equal(caps.outputView, true, JSON.stringify(caps));
    assert.ok(caps.output.includes('svg'), JSON.stringify(caps.output));
    const before = new Set(fs.readdirSync(downloads));
    await click('#play [data-play="sq1"] .btn', 'Save animated SVG');
    const name = await waitFor(() => fs.readdirSync(downloads).find((f) => !before.has(f) && f.endsWith('.svg') && fs.statSync(path.join(downloads, f)).size > 0), '내려받은 움직이는 SVG', 15000);
    await sleep(300);
    savedFile = path.join(downloads, name);
    const saved = fs.readFileSync(savedFile, 'utf8');
    assert.match(name, /^개발자들이 개념 화면을 추가하고 공유할 수 있게 한다-만들기 먼저/);
    assert.equal(saved, movingSvg, '저장한 파일은 미리보기와 같은 글이다');
    assert.match(saved, /<animateTransform /);
    await waitFor(() => frameEval(`!document.getElementById('toast').hidden && document.getElementById('toast').textContent.startsWith('Saved 개발자들이 개념 화면을')`), '저장 알림');
    fs.copyFileSync(savedFile, path.join(shots, 'task-tree-moving.svg'));
    await click('.icon-btn[aria-controls="play"]');
    await waitFor(() => frameEval(`!document.getElementById('play')`), '재생 칸 닫힘');
  });

  // 저장한 파일을 보통 페이지의 <img> 로 연다(슬라이드에 넣은 것과 같다). 이 화면을 떠나지 않게 새 탭에서 본다
  await step('저장한 움직이는 SVG 는 보통 페이지의 <img> 안에서 저절로 재생되고 끝에서 멈춘다', async () => {
    assert.ok(savedFile, '앞 단계에서 저장한 파일');
    const page = path.join(downloads, 'play.html');
    fs.writeFileSync(page, `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#ffffff}img{display:block}</style></head><body><img id="moving" src="${encodeURIComponent(path.basename(savedFile))}" width="640" height="360"></body></html>`);
    const tab = await (await fetch(`http://127.0.0.1:${DEBUG}/json/new?${pathToFileURL(page).href}`, { method: 'PUT' })).json();
    const ws2 = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((r) => { ws2.onopen = r; });
    let n = 0;
    const back = new Map();
    ws2.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id) { back.get(m.id)?.(m); back.delete(m.id); }
    };
    const send2 = (method, params = {}) => new Promise((resolve, reject) => {
      const i = (n += 1);
      back.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
      ws2.send(JSON.stringify({ id: i, method, params }));
    });
    try {
      await send2('Emulation.setDeviceMetricsOverride', { width: 800, height: 500, deviceScaleFactor: 1, mobile: false });
      const inPage = async (expression) => (await send2('Runtime.evaluate', { expression, returnByValue: true })).result.value;
      const box = await waitFor(() => inPage(`(() => { const i = document.getElementById('moving'); if (!i || !i.complete || !i.naturalWidth) return null; const r = i.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`), '페이지의 그림이 읽힘');
      const first = await shootArea(box, send2);
      await sleep(4300);
      const end = await shootArea(box, send2);
      assert.notEqual(first.hash, end.hash, '<img> 안에서 움직였다');
      assert.equal((await shootArea(box, send2)).hash, end.hash, '끝난 뒤에는 마지막 모습에서 멈춘다');
      fs.writeFileSync(path.join(shots, '12-페이지의-img-처음.png'), first.full);
      fs.writeFileSync(path.join(shots, '13-페이지의-img-끝.png'), end.full);
    } finally {
      ws2.close();
      await fetch(`http://127.0.0.1:${DEBUG}/json/close/${tab.id}`).catch(() => {});
      await send('Page.bringToFront').catch(() => {});
    }
  });

  await step('좁은 화면에서도 가로로 넘치지 않는다', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 1, mobile: true });
    await sleep(400);
    assert.ok(await frameEval(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`));
    await shot('05-좁은-화면');
    await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
  });

  await step('AIC 화면 언어를 한국어로 바꾸면 이 화면도 한국어로 다시 열린다', async () => {
    await setLanguage('ko');
    await waitFor(() => frameEval(`document.documentElement.lang === 'ko' && !!document.querySelector('section[aria-label="목표"]') && document.querySelectorAll('[data-task]').length >= 5`), '한국어 화면', 15000);
    assert.ok(await frameEval(`!!document.querySelector('.icon-btn[aria-label="모두 펼치기"]')`), '위쪽 아이콘의 이름');
    assert.ok(await frameEval(`[...document.querySelectorAll('select.status option')].some((o) => o.textContent === '할 일')`), '상태 고르는 칸');
    const row = await locate(`[data-task="${ids.$써보기}"]`);
    await clickAt(row.left + row.w * 0.75, row.y);
    await waitFor(() => frameEval(`!document.getElementById('quickTalk').hidden`), '말 칸이 뜸');
    assert.deepEqual(await frameEval(`[document.getElementById('quickSaid').placeholder, document.getElementById('quickSend').textContent]`), ['고른 것에 대해 AI 에게 말하기', '보내기']);
    await shot('07-한국어');
    await frameEval(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await setLanguage('en');
    await waitFor(() => frameEval(`document.documentElement.lang === 'en' && !!document.querySelector('section[aria-label="Goal"]')`), '영어 화면으로 돌아옴', 15000);
  });

  await step('화면 코드에 오류가 나지 않았다', async () => {
    assert.deepEqual(problems, []);
  });
  await shot('06-끝');
} catch (e) {
  exitCode = 1;
  console.log(`중단: ${e.stack}`);
  await shot('중단').catch(() => {});
} finally {
  console.log(`\n${results.filter((r) => r.startsWith('통과')).length} 통과, ${results.filter((r) => r.startsWith('실패')).length} 실패. 화면 사진: ${shots}`);
  ws.close();
  finish();
}
