// 사람의 되돌리기와 다시 하기(032 42.5절)를 실제 브라우저로 본다. 위쪽 줄의 [되돌리기] [다시 하기] 버튼, 할 것이 없을 때 흐린 버튼과 다음
// 단계의 요약(title), Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y, 글 입력 칸에서는 키를 받지 않는 것, 플러그인 화면의 call('undo'), 거절의 글을 본다.
// npm test 에는 넣지 않는다.
//   node tests/browser/undo.check.mjs
// 빈 데이터 폴더로 코어(소스)를 켜고 aic.story 작업을 하나 만든다. Edge 나 Chrome 이 필요하다. 포트는 AIC_PORT(기본 4481)와 그다음 번호(브라우저
// 조종)를 쓴다. 화면 사진은 AIC_SHOTS 폴더(없으면 임시 폴더 아래 aic-undo-shots-*)에 남긴다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.AIC_PORT ?? 4481);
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-undo-'));
const data = path.join(tmp, 'data');
// 화면 사진은 끝난 뒤에도 남긴다(임시 데이터 폴더는 지운다)
const shots = process.env.AIC_SHOTS ?? fs.mkdtempSync(path.join(os.tmpdir(), 'aic-undo-shots-'));
fs.mkdirSync(shots, { recursive: true });
// 화면의 글은 한국어로 본다(이 컴퓨터의 언어와 상관없이). 커서는 켠 채다. AI 는 마지막 요청에 done 을 적어 사람에게 돌려준다
const core = spawn(process.execPath, ['--import', 'tsx', 'packages/core/src/main.ts', '--port', String(PORT), '--data', data], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, AIC_NO_BROWSER: '1', AIC_LANG: process.env.AIC_CHECK_LANG ?? 'ko' } });
core.stdout.resume();
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, '--window-size=1300,900', 'about:blank'], { stdio: 'ignore' });

let exitCode = 0;
const results = [];
let ws = null;
let id = 0;
const waiting = new Map();
const problems = [];
let frameSession = null;

function send(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const i = ++id;
    waiting.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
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
/** 플러그인 화면(sandbox iframe) 안에서 돈다. */
async function frameEval(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, frameSession);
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
/** 지금 초점이 있는 프레임에 Ctrl(과 Shift)를 누른 글쇠 하나를 보낸다. */
async function chord(letter, shift = false) {
  const key = shift ? letter.toUpperCase() : letter;
  const code = `Key${letter.toUpperCase()}`;
  const vk = letter.toUpperCase().charCodeAt(0);
  const common = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: 2 | (shift ? 8 : 0) };
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...common });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...common });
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
      const init = await fetch(`${U}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpId, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'undo-check', version: '1' } } }) });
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

  // 사람이 작업 하나를 만든다. 화면은 열자마자 가장 나중에 만든 작업을 연다
  const made = await api('/api/documents', { title: '되돌리기 확인', plugin: 'aic.story' });
  assert.ok(made.documentId, JSON.stringify(made));
  const doc = made.documentId;
  const latest = async () => (await api(`/api/documents/${encodeURIComponent(doc)}/waiting`)).latest;
  const coreState = () => api(`/api/documents/${encodeURIComponent(doc)}/undo-state?instance=p1`);
  const personOp = async (steps) => {
    const out = await api(`/api/documents/${encodeURIComponent(doc)}/operations`, { requestId: `check-op-${Date.now()}-${Math.random()}`, base: await latest(), steps });
    assert.equal(out.ok, true, JSON.stringify(out));
    return out;
  };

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
    // 플러그인 화면은 sandbox 라 따로 붙는다
    if (m.method === 'Target.attachedToTarget' && m.params.targetInfo.type === 'iframe') {
      frameSession = m.params.sessionId;
      send('Runtime.enable', {}, frameSession);
    }
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
  await send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${U}/#key=${keys.human}` });
  await waitFor(() => hostEval(`document.getElementById('workTitle').textContent === '되돌리기 확인'`), '작업이 열림', 20000);

  /** 두 버튼의 [보임, 흐림, title]. */
  const buttons = () => hostEval(`['undoBtn', 'redoBtn'].map((id) => { const b = document.getElementById(id); return [!b.hidden, b.disabled, b.title]; })`);
  const status = () => hostEval(`[document.getElementById('status').textContent, document.getElementById('status').classList.contains('bad')]`);
  /** 키가 호스트에 가도록 초점을 호스트로 돌린다(플러그인 화면 안의 키는 호스트가 받지 못한다). */
  const focusHost = () => hostEval(`(() => { document.activeElement?.blur(); return document.activeElement === document.body; })()`);
  let a = null;
  let first = null;

  await step('할 것이 없으면 두 버튼이 보이되 흐리고, 마우스를 올리면 할 것이 없다고 알린다', async () => {
    await waitFor(async () => (await buttons())[0][0], '버튼');
    assert.deepEqual(await buttons(), [
      [true, true, '되돌릴 것이 없습니다'],
      [true, true, '다시 할 것이 없습니다'],
    ]);
    await shot('01-흐린-버튼');
  });

  await step('사람이 고치면 알림으로 [되돌리기] 가 밝아지고 title 에 다음 단계의 요약이 든다', async () => {
    first = await personOp([{ op: 'node.add', as: '$a', input: { name: '철수' } }]);
    a = first.ids.$a;
    await waitFor(async () => !(await buttons())[0][1], '[되돌리기] 밝아짐');
    assert.deepEqual(await buttons(), [
      [true, false, `되돌리기 (Ctrl+Z): ${first.summary}`],
      [true, true, '다시 할 것이 없습니다'],
    ]);
  });

  await step('[되돌리기] 를 누르면 되돌리고 [다시 하기] 가 밝아진다', async () => {
    await hostEval(`document.getElementById('undoBtn').click(), true`);
    await waitFor(async () => (await coreState()).canRedo === true, '코어의 다시 하기');
    assert.equal((await coreState()).canUndo, false);
    await waitFor(async () => JSON.stringify(await buttons()) === JSON.stringify([[true, true, '되돌릴 것이 없습니다'], [true, false, `다시 하기 (Ctrl+Shift+Z): ${first.summary}`]]), '버튼').catch(async (e) => {
      throw new Error(`${e.message}, 지금: ${JSON.stringify(await buttons())}`);
    });
    await shot('02-되돌린-뒤');
  });

  await step('Ctrl+Shift+Z 는 다시 하기, Ctrl+Z 는 되돌리기, Ctrl+Y 는 다시 하기다', async () => {
    assert.equal(await focusHost(), true);
    await chord('z', true);
    await waitFor(async () => (await coreState()).canUndo === true && (await coreState()).canRedo === false, 'Ctrl+Shift+Z');
    await waitFor(async () => !(await buttons())[0][1], '[되돌리기] 밝아짐');
    await chord('z');
    await waitFor(async () => (await coreState()).canUndo === false, 'Ctrl+Z');
    await waitFor(async () => !(await buttons())[1][1], '[다시 하기] 밝아짐');
    await chord('y');
    await waitFor(async () => (await coreState()).canUndo === true && (await coreState()).canRedo === false, 'Ctrl+Y');
  });

  await step('글 입력 칸에 초점이 있으면 Ctrl+Z 를 받지 않는다(브라우저의 글 되돌리기)', async () => {
    const before = await latest();
    await hostEval(`(() => { const i = document.createElement('input'); i.id = 'undoProbe'; document.body.append(i); i.focus(); return document.activeElement === i; })()`);
    await chord('z');
    await sleep(600);
    assert.equal(await latest(), before, '아무것도 보내지 않았다');
    assert.equal((await coreState()).canUndo, true);
    await hostEval(`document.getElementById('undoProbe').remove(), true`);
  });

  await step("플러그인 화면은 call('undo') 와 call('redo') 로 보낸다", async () => {
    await waitFor(() => frameSession, '플러그인 화면');
    const callFromFrame = (method) =>
      frameEval(`new Promise((resolve) => {
        const id = 900000 + Math.floor(Math.random() * 1000);
        addEventListener('message', function on(e) {
          if (e.data?.aic !== 1 || e.data.id !== id) return;
          removeEventListener('message', on);
          resolve(e.data.error ? { error: e.data.error } : e.data.result);
        });
        parent.postMessage({ aic: 1, id, method: ${JSON.stringify(method)} }, '*');
      })`);
    const u = await waitFor(() => callFromFrame('undo'), 'undo 답');
    assert.deepEqual([u.ok, u.kind, u.step?.revision], [true, 'withdraw', first.revision], JSON.stringify(u));
    await waitFor(async () => (await coreState()).canRedo === true, '코어의 다시 하기');
    const r = await callFromFrame('redo');
    assert.deepEqual([r.ok, r.kind], [true, 'reinstate'], JSON.stringify(r));
    await waitFor(async () => (await coreState()).canUndo === true, '코어의 되돌리기');
  });

  await step('되돌리지 않으면 그 까닭을 상태 줄에 보인다(그 뒤에 AI 가 같은 부분을 고침)', async () => {
    // AI 의 요청이 사람의 변경을 공통에 넣고 같은 node 를 고친다. done 으로 커서를 사람에게 돌려준다
    const fixed = await mcp('apply_operation', { document: doc, request_id: 'ai-fix-1', base_revision: await latest(), steps: [{ op: 'node.update', input: { node: a, name: 'AI 가 고침' } }], done: true });
    assert.equal(fixed.ok, true, JSON.stringify(fixed));
    await waitFor(async () => (await hostEval(`instancesState?.cursor?.holder`)) === 'human', '커서가 사람에게');
    const before = await latest();
    // 알림으로 시작한 다시 읽기가 끝난 뒤 누른다. 늦게 끝난 읽기가 상태 줄을 "기준 h.." 로 덮지 않게 한다
    await waitFor(async () => (await hostEval(`latestRev`)) === before, '화면이 새 기준을 읽음');
    await sleep(300);
    assert.equal(await focusHost(), true);
    await chord('z');
    await waitFor(async () => JSON.stringify(await status()) === JSON.stringify(['그 뒤에 AI 나 다른 사람이 이 부분을 고쳐 되돌리지 않았습니다', true]), '거절의 글').catch(async (e) => {
      throw new Error(`${e.message}, 지금: ${JSON.stringify(await status())}`);
    });
    assert.equal(await latest(), before, '거절은 아무것도 바꾸지 않았다');
    // 그 단계는 목록에 남는다
    assert.equal((await coreState()).undo?.revision, first.revision);
    await shot('03-거절');
  });

  await step('좁은 창(375px)에서도 위쪽 줄이 옆으로 넘치지 않는다', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await sleep(300);
    assert.equal(await hostEval(`document.documentElement.scrollWidth > window.innerWidth`), false);
    assert.equal(await hostEval(`(() => { const r = document.getElementById('redoBtn').getBoundingClientRect(); return r.right <= window.innerWidth && r.width > 0; })()`), true);
    await shot('04-좁은-창');
    await send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false });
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
