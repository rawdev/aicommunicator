// 바깥 툴 예제(examples/outside-tool, 가이드 4.10절)를 처음부터 끝까지 실제 코어와 브라우저로 본다. npm test 에는 넣지 않는다.
//   node tests/browser/outside-tool.check.mjs
// 임시 데이터 폴더에 중계기 연결(connections.json)과 키(secrets.json)를 적고, 예제 플러그인을 그 폴더에 설치한 뒤 aic start(소스)를 켠다.
// 가짜 편집기는 이 프로세스 안에서 빈 포트로 켠다. 화면을 열어 중계기 허락 창을 누르고 [Link] 를 누른 뒤, AI 키의 apply_operation 이
// 편집기의 상자를 만들고 옮기는지, 편집기에서 옮기면 record 가 바뀌는지(바깥 자료 표시와 함께), 편집기에서 고르면 read_selection 에 나오는지,
// show_on_screen 이 편집기에서도 고르는지, 양쪽이 바꾸면 부딪힘과 두 버튼이 보이는지, 편집기에서 지우면 record 가 지워지는지 본다.
// Edge 나 Chrome 이 필요하다(AIC_BROWSER 로 경로를 준다). 포트는 AIC_PORT(기본 4501)와 그다음 번호(브라우저 조종)를 쓴다. 키는 찍지 않는다.
import '../test-env.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startEditor } from '../../examples/outside-tool/tool/editor.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.AIC_PORT ?? 4501);
const DEBUG = PORT + 1;
const U = `http://127.0.0.1:${PORT}`;
const PLUGIN = 'example.outside-tool';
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-outside-tool-'));
const data = path.join(tmp, 'data');
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(data, { recursive: true });
fs.mkdirSync(shots, { recursive: true });

// 편집기와 키. 키는 시험마다 새로 만들고 파일(임시 폴더의 secrets.json)에만 둔다
const key = randomBytes(24).toString('base64url');
const editor = await startEditor({ key, port: 0, sceneFile: path.join(tmp, 'scene.json') });
const editorApi = async (p, body) => {
  const res = await fetch(`${editor.url}${p}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  assert.equal(res.status, 200, `${p}: ${res.status}`);
  return res.json();
};
fs.writeFileSync(
  path.join(data, 'connections.json'),
  JSON.stringify(
    {
      'outside-tool-example': {
        transport: 'stdio',
        command: process.execPath,
        args: [path.join(root, 'examples/outside-tool/relay/relay.mjs')],
        relay: true,
        relayCallsPerHour: 100000,
        env: { OUTSIDE_TOOL_URL: editor.url },
      },
    },
    null,
    2,
  ),
);
fs.writeFileSync(path.join(data, 'secrets.json'), JSON.stringify({ 'outside-tool-example': { env: { OUTSIDE_TOOL_KEY: key } } }, null, 2));

// 예제 플러그인을 임시 데이터 폴더에 설치한다. 등록 사이트에 묻지 않게 닿지 않는 주소를 준다
const installed = spawnSync(process.execPath, ['--import', 'tsx', 'packages/cli/src/aic.ts', 'plugin', 'install', 'examples/outside-tool/plugin', '--yes', '--data', data, '--registry', 'http://127.0.0.1:1'], { cwd: root, encoding: 'utf8' });
if (installed.status !== 0) {
  console.error(`플러그인 설치 실패: ${installed.stdout}${installed.stderr}`);
  await editor.close();
  process.exit(1);
}

const core = spawn(process.execPath, ['--import', 'tsx', 'packages/cli/src/aic.ts', 'start', '--port', String(PORT), '--data', data], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, AIC_NO_BROWSER: '1', AIC_LANG: 'en' } });
let coreOut = '';
core.stdout.on('data', (c) => (coreOut += c));
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, '--window-size=1300,900', 'about:blank'], { stdio: 'ignore' });

let exitCode = 0;
let ws = null;
let id = 0;
const waiting = new Map();
const problems = [];
const frames = new Set();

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
  await editor.close();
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
    await sleep(100);
  }
  throw new Error(`기다리다 끝남: ${what}${last ? ` (${last.message})` : ''}`);
}

async function evalIn(expression, sessionId) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
const hostEval = (expression) => evalIn(expression);
/** 예제 화면에 붙은 세션. 커서가 옮겨 호스트가 화면을 다시 올리면 새로 붙으므로 가장 나중의 것을 찾는다. */
const frame = () =>
  waitFor(async () => {
    for (const session of [...frames].reverse()) {
      const href = await evalIn('location.href', session).catch(() => '');
      if (href.includes(`/plugin/${PLUGIN}/`) && (await evalIn(`document.readyState === 'complete'`, session).catch(() => false))) return session;
    }
    return null;
  }, '예제 화면', 15000);
const inFrame = async (expression) => evalIn(expression, await frame());

async function clickAt(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}
async function hostClick(selector) {
  await waitFor(() => hostEval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && el.getClientRects().length > 0; })()`), selector);
  await hostEval(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
  const p = await hostEval(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await clickAt(p.x, p.y);
}
/** 예제 화면 안의 요소를 실제 마우스로 누른다. */
async function frameClick(selector) {
  const session = await frame();
  await waitFor(() => evalIn(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && el.getClientRects().length > 0 && !el.disabled; })()`, session), selector);
  const off = await hostEval(`(() => { const f = [...document.querySelectorAll('iframe')].find((x) => x.getClientRects().length > 0 && (x.src || '').includes('/plugin/${PLUGIN}/')); const r = f.getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
  const p = await evalIn(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, session);
  await clickAt(off.x + p.x, off.y + p.y);
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const file = path.join(shots, `${name}.png`);
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  return file;
}
let count = 0;
async function step(name, fn) {
  count += 1;
  try {
    await fn();
    console.log(`통과  ${name}`);
  } catch (e) {
    exitCode = 1;
    console.log(`실패  ${name}: ${e.message}`);
    await shot(`실패-${count}`).catch(() => {});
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
  const mcp = async (tool, args) => {
    const headers = { authorization: `Bearer ${keys.ai}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (!mcpSession) {
      const init = await fetch(`${U}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpId, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'outside-tool-check', version: '1' } } }) });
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

  const opened = await mcp('create_document', { title: 'outside tool check', plugin: PLUGIN });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const chosen = await api(`/api/starts/${encodeURIComponent(opened.start)}/choose`, { title: opened.title });
  assert.equal(chosen.ok, true, JSON.stringify(chosen));
  const doc = chosen.start.document;
  const latest = async () => (await api(`/api/documents/${doc}/concept`)).base;
  /** AI 의 apply_operation. done 이면 커서를 돌려준다 */
  const apply = async (steps, done = true) => {
    const r = await mcp('apply_operation', { document: doc, request_id: `op-${++mcpId}`, base_revision: await latest(), steps, done });
    assert.equal(r.ok, true, JSON.stringify(r));
    return r;
  };
  const records = async () => {
    const c = await api(`/api/documents/${doc}/concept`);
    return (c.withOthers ?? c.body).boxes;
  };
  const holder = async () => (await api(`/api/documents/${doc}/instances`)).cursor?.holder ?? null;
  const giveBack = async () => {
    if ((await holder()) === 'human') assert.equal((await api(`/api/documents/${doc}/cursor`, { action: 'done' })).ok, true);
  };
  const boxOf = (aicId) => editor.scene().boxes.find((b) => b.aicId === aicId);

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
    if (m.method === 'Target.attachedToTarget' && m.params.targetInfo.type === 'iframe') {
      frames.add(m.params.sessionId);
      send('Runtime.enable', {}, m.params.sessionId).catch(() => {});
    }
    if (m.method === 'Target.detachedFromTarget') frames.delete(m.params.sessionId);
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
  await send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${U}/#key=${keys.human}` });
  await waitFor(() => hostEval(`document.getElementById('workTitle').textContent === 'outside tool check'`), '작업이 열림', 20000);

  await step('화면이 열리면 중계기 허락 창이 뜨고, [Connect] 를 누르면 화면이 편집기에 이어진다', async () => {
    await waitFor(() => hostEval(`!!document.querySelector('[data-relay-dialog="relay"]')`), '중계기 허락 창', 20000);
    const dialog = await hostEval(`document.querySelector('[data-relay-dialog="relay"]').closest('dialog, .dialog, [role="dialog"]')?.textContent ?? document.body.textContent`);
    assert.match(dialog, /Example editor relay/);
    assert.match(dialog, /127\.0\.0\.1/);
    assert.ok(!dialog.includes(key), '창에 키가 없다');
    await shot('1-허락-창');
    await hostClick('#dialogOk');
    await waitFor(async () => (await inFrame(`document.getElementById('connText').textContent`)) === 'Connected to the example editor', '연결됨', 20000);
  });

  await step('[Link] 를 누르면 작업에 키가 적히고 장면이 이 작업에 이어진다. 잇기는 사람의 쓰기라 커서를 쥔다', async () => {
    await waitFor(() => inFrame(`!document.getElementById('linkNote').hidden`), 'Link 안내', 10000);
    await frameClick('#link');
    await waitFor(() => editor.scene().link !== null, '장면의 잇기', 15000);
    const c = await api(`/api/documents/${doc}/concept`);
    assert.equal((c.withOthers ?? c.body).link, editor.scene().link);
    assert.equal(await holder(), 'human');
    await giveBack();
    await waitFor(() => inFrame(`document.getElementById('linkNote').hidden`), 'Link 안내가 사라짐', 10000);
  });

  let first = null;
  await step('AI 가 apply_operation 으로 상자를 만들고 옮기면 편집기의 상자가 만들어지고 옮겨진다. 화면은 쓰지 않으므로 커서는 비어 있다', async () => {
    const r = await apply([{ op: 'box.add', as: '$a', input: { name: 'Start', x: 40, y: 40, color: 'green' } }]);
    first = r.ids.$a;
    await waitFor(() => boxOf(first), '편집기에 상자', 20000);
    assert.deepEqual([boxOf(first).name, boxOf(first).x, boxOf(first).color], ['Start', 40, 'green']);
    await apply([{ op: 'box.set', input: { box: first, x: 300, y: 120 } }]);
    await waitFor(() => boxOf(first)?.x === 300 && boxOf(first)?.base?.x === 300, '편집기의 상자가 옮겨짐', 20000);
    assert.equal(await holder(), null, '화면은 커서를 쥐지 않는다');
    await waitFor(() => inFrame(`document.querySelector('#list li[data-id="${first}"]')?.textContent.includes('at 300, 120')`), '화면의 목록', 10000);
    await shot('2-AI-변경');
  });

  await step('사람이 편집기에서 옮기면 record 가 바뀌고, AI 는 그 record 를 바깥 자료로 읽는다', async () => {
    const t = boxOf(first).id;
    await editorApi('/api/edit', { do: 'set', id: t, x: 620, y: 300 });
    await waitFor(async () => (await records()).find((b) => b.id === first)?.x === 620, 'record 가 바뀜', 20000);
    assert.equal(await holder(), 'human', '화면의 쓰기는 사람의 쓰기다');
    await giveBack();
    const text = await mcp('read_concept', { document: doc });
    assert.match(text, /620/);
    assert.match(text, /Relay data/, 'AI 가 읽는 글에 바깥 자료 표시가 있다');
    assert.match(text, /outside-tool-example/, '어느 중계기에서 왔는지도 있다');
    await waitFor(() => boxOf(first)?.base?.x === 620, '편집기의 기준이 고쳐짐', 20000);
  });

  await step('사람이 편집기에서 고르면 화면이 setPick 으로 알리고 AI 가 read_selection 으로 읽는다', async () => {
    const t = boxOf(first).id;
    await editorApi('/api/edit', { do: 'select', ids: [t] });
    const text = await waitFor(async () => {
      const s = await mcp('read_selection', { document: doc });
      return typeof s === 'string' && s.includes(first) && s.includes('example editor') ? s : null;
    }, 'read_selection 에 나옴', 20000);
    assert.match(text, /Start/);
    await waitFor(() => inFrame(`document.querySelector('#list li[data-id="${first}"]')?.classList.contains('pick')`), '화면에도 고른 표시', 10000);
  });

  await step('AI 가 show_on_screen 으로 보이면 화면이 칠하고 편집기에서도 그 상자를 고른다', async () => {
    const second = (await apply([{ op: 'box.add', as: '$b', input: { name: 'Second', x: 600, y: 40, color: 'purple' } }])).ids.$b;
    await waitFor(() => boxOf(second), '둘째 상자', 20000);
    const shown = await mcp('show_on_screen', { document: doc, records: [second], said: 'This is the second box' });
    assert.equal(shown.ok, true, JSON.stringify(shown));
    await waitFor(() => inFrame(`!!document.querySelector('#board .ring.ai')`), '화면의 칠함', 10000);
    await waitFor(() => editor.scene().selected.length === 1 && editor.scene().selected[0] === boxOf(second).id, '편집기에서 골라짐', 10000);
    await shot('3-보이기');
  });

  await step('양쪽이 같은 상자를 바꾸면 부딪힘과 두 버튼이 보이고, AI 가 커서를 쥔 동안 편집기 값 버튼은 막힌다. 작업의 값을 고르면 편집기가 따른다', async () => {
    const t = boxOf(first).id;
    // AI 가 커서를 쥔 채 바꾸고, 그 사이 사람이 편집기에서 바꾼다
    await editorApi('/api/edit', { do: 'set', id: t, name: 'Edited in the editor' });
    await apply([{ op: 'box.set', input: { box: first, name: 'Renamed by the AI' } }], false);
    assert.equal(await holder(), 'ai');
    await waitFor(() => inFrame(`!!document.querySelector('[data-conflict="${first}"]')`), '부딪힘 표시', 20000);
    const buttons = await inFrame(`[...document.querySelectorAll('[data-conflict="${first}"] button')].map((b) => [b.textContent, b.disabled])`);
    assert.deepEqual(buttons, [["Use the editor's", true], ["Use this work's", false]]);
    assert.equal(boxOf(first).name, 'Edited in the editor', '편집기 값을 덮지 않았다');
    await shot('4-부딪힘');
    await frameClick(`[data-conflict="${first}"] button:last-of-type`);
    await waitFor(() => boxOf(first)?.name === 'Renamed by the AI', '편집기가 작업의 값을 따름', 20000);
    await waitFor(() => inFrame(`!document.querySelector('[data-conflict]')`), '부딪힘이 사라짐', 20000);
    await mcp('read_changes', { document: doc, done: true });
  });

  await step('AI 가 커서를 쥔 동안 편집기에서 바꾼 것은 기다리는 수로 보이고, 커서가 비면 들어온다', async () => {
    const t = boxOf(first).id;
    await apply([{ op: 'box.add', input: { name: 'Third' } }], false);
    await editorApi('/api/edit', { do: 'set', id: t, y: 500 });
    await waitFor(() => inFrame(`!document.getElementById('waiting').hidden && /1 change made in the editor is waiting/.test(document.getElementById('waiting').textContent)`), '기다리는 수', 20000);
    assert.equal((await records()).find((b) => b.id === first).y, 300, '아직 들이지 않는다');
    await mcp('read_changes', { document: doc, done: true });
    await waitFor(async () => (await records()).find((b) => b.id === first)?.y === 500, '커서가 빈 뒤 들어옴', 20000);
    await giveBack();
  });

  await step('사람이 편집기에서 상자를 지우면 record 가 지워지고, 편집기의 지운 목록도 비워진다', async () => {
    const t = boxOf(first).id;
    await editorApi('/api/edit', { do: 'delete', ids: [t] });
    await waitFor(async () => !(await records()).some((b) => b.id === first), 'record 가 지워짐', 20000);
    await waitFor(() => editor.scene().removed.length === 0, '지운 목록을 잊음', 20000);
    await giveBack();
    assert.equal(editor.scene().boxes.length, (await records()).length, '양쪽 상자 수가 같다');
  });

  await step('화면 스크립트에 오류가 없다', async () => {
    assert.deepEqual(problems, []);
  });

  await step('편집기 자기 화면: 키를 주소의 # 뒤에서 읽어 상자를 그리고, [New box] 와 끌어 옮기기가 편집기에 닿는다', async () => {
    await send('Page.navigate', { url: `${editor.url}/#key=${key}` });
    const shown = () => hostEval(`document.querySelectorAll('#board g.box').length`);
    await waitFor(async () => (await shown()) === editor.scene().boxes.length && editor.scene().boxes.length > 0, '편집기 화면의 상자', 10000);
    const before = editor.scene().boxes.length;
    await hostClick('#new');
    await waitFor(() => editor.scene().boxes.length === before + 1, '새 상자', 10000);
    // 장면의 상자는 제자리에서 바뀌므로 값을 복사해 둔다
    const target = { ...editor.scene().boxes[0] };
    const p = await hostEval(`(() => { const r = document.querySelector('#board g.box[data-id="${target.id}"] rect').getBoundingClientRect(); return { x: r.left + 20, y: r.top + 20 }; })()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 5; i += 1) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x + i * 20, y: p.y + i * 10, button: 'left', buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x + 100, y: p.y + 50, button: 'left', clickCount: 1 });
    await waitFor(() => editor.scene().boxes[0].x !== target.x, '끌어 옮김', 10000);
    assert.deepEqual(editor.scene().selected, [target.id], '누른 상자가 골라진다');
    assert.equal(await hostEval(`document.getElementById('error').textContent`), '');
    assert.deepEqual(problems, []);
    await shot('5-편집기');
  });
} catch (e) {
  exitCode = 1;
  console.log(`실패  ${e.message}`);
}
await finish();
