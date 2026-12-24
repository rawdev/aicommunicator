// AI 가 보인 곳(draft_ai_show_on_screen.md 5절과 11절, rawdev 2026-12-07)의 띠와 화면을 실제 브라우저로 본다. npm test 에는 넣지 않는다.
//   node tests/browser/show.check.mjs                     (한국어 화면)
//   AIC_CHECK_LANG=en node tests/browser/show.check.mjs   (영어 화면)
// 빈 데이터 폴더로 aic start(소스)를 켜고 마인드맵(주 화면), 트리, SVG 그림(supports 를 밝히지 않는 화면) 세 화면의 작업을 만든다. AI 가
// show_on_screen 을 부르면 팁 줄 아래에 "<AI 이름>: <말>" 띠가 보이고 마인드맵이 칠하는지, 화면의 다른 곳을 누르면 칠한 것과 띠가 함께 사라지는지,
// × 가 둘 다 지우는지, 다른 화면의 것이면 [보기] 가 붙고 그것이 화면을 옮기지 않고 커서도 쥐지 않은 채 보기 탭으로 여는지, 보기 탭의 화면에서
// 다른 곳을 누르면 띠가 닫히는지, supports 를 밝히지 않은 화면에는 show 와 show-clear 를 보내지 않는지, 다시 열면 GET .../show 로 띠를
// 다시 보이는지, 390, 768, 1300px 창에서 위쪽 줄과 띠가 넘치지 않는지 본다. Edge 나 Chrome 이 필요하다. 다른 곳에 있으면 AIC_BROWSER 에
// 경로를 적는다. 포트는 AIC_PORT(기본 4461)와 그다음 번호(브라우저 조종)를 쓴다. 화면 사진은 AIC_SHOTS 폴더에 남긴다.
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
const LANG = process.env.AIC_CHECK_LANG === 'en' ? 'en' : 'ko';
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

// 화면의 글. 띠의 말(said)은 AI 가 사람의 언어로 쓴다
const TEXT = {
  ko: {
    view: '보기',
    close: 'AI 가 보인 곳 닫기',
    edit: '고치기',
    lodging: '숙소 가지를 보세요',
    transport: '교통 가지도 함께 봐 주세요',
    install: '설치 파일 노드가 아직 비어 있습니다',
    wing: '아이콘의 왼쪽 날개입니다. 색을 바꾸면 로켓이 더 잘 보일 것 같아요. 오른쪽 칸의 보기 탭에서 확인해 보세요',
    wing2: '왼쪽 날개와 그 옆의 창문을 함께 보세요. 둘 다 같은 색이라 구분이 잘 되지 않습니다. 하나만 바꿔 볼까요',
  },
  en: {
    view: 'View',
    close: 'Close what the AI showed',
    edit: 'Edit',
    lodging: 'Look at the lodging branch',
    transport: 'Please look at the transport branch too',
    install: 'The installer node is still empty',
    wing: 'This is the left wing of the icon. A new color would make the rocket easier to see. Check it in the View tab on the right',
    wing2: 'Look at the left wing and the window next to it. They have the same color, so they are hard to tell apart. Shall we change one',
  },
}[LANG];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-show-'));
const data = path.join(tmp, 'data');
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(shots, { recursive: true });
const core = spawn(process.execPath, ['--import', 'tsx', 'packages/cli/src/aic.ts', 'start', '--port', String(PORT), '--data', data], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, AIC_NO_BROWSER: '1', AIC_LANG: LANG } });
let coreOut = '';
core.stdout.on('data', (c) => (coreOut += c));
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, '--window-size=1300,900', 'about:blank'], { stdio: 'ignore' });

let exitCode = 0;
const results = [];
let ws = null;
let id = 0;
const waiting = new Map();
const problems = [];
/** 붙은 플러그인 화면(sandbox iframe)의 세션. 붙을 때는 주소가 아직 없을 수 있어 찾을 때 그 안에서 주소를 읽는다. */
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

async function evalIn(expression, sessionId) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
const hostEval = (expression) => evalIn(expression);
/** 그 플러그인의 화면에 붙은 세션. 가장 나중에 붙은 것이다(보기 탭을 다시 열면 새로 붙는다). */
const frameOf = (plugin) =>
  waitFor(async () => {
    for (const session of [...frames].reverse()) {
      const href = await evalIn('location.href', session).catch(() => '');
      if (href.includes(`/plugin/${plugin}/`)) return session;
    }
    return null;
  }, `${plugin} 화면`, 15000);

async function clickAt(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}
async function hostClick(selector) {
  await waitFor(() => hostEval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && el.getClientRects().length > 0; })()`), selector);
  // 막 나타난 요소가 플러그인 화면 위에 겹치면 브라우저가 겹친 곳을 갱신하기 전에 누른 것이 iframe 으로 간다. 두 프레임 기다린다
  await hostEval(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
  const p = await hostEval(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await clickAt(p.x, p.y);
}
/**
 * 플러그인 화면에서 아무것도 없는 곳을 누른다. frameSelector 는 호스트에서 그 iframe 을 찾는 식, empty 는 화면 안에서 빈 곳인지 보는 식이다(el 을 받는다).
 * 화면 안의 격자를 돌며 처음 맞는 곳을 누른다.
 */
async function clickEmpty(session, frameSelector, empty) {
  const off = await hostEval(`(() => { const r = ${frameSelector}.getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
  const p = await evalIn(`(() => {
    const ok = (el) => ${empty};
    const w = document.documentElement.clientWidth;
    const h = document.documentElement.clientHeight;
    for (let y = h - 12; y > 12; y -= 24) for (let x = 12; x < w - 12; x += 24) {
      const el = document.elementFromPoint(x, y);
      if (el && ok(el)) return { x, y };
    }
    return null;
  })()`, session);
  assert.ok(p, '화면 안에 빈 곳이 없다');
  await clickAt(off.x + p.x, off.y + p.y);
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const file = path.join(shots, `${name}.png`);
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  return file;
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
    await shot(`${LANG}-실패-${results.length}`).catch(() => {});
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
      const init = await fetch(`${U}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpId, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'show-check', version: '1' } } }) });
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

  // 작업: 마인드맵(p1, 주 화면), 트리(p2), SVG 그림(p3). 플러그인 operation 은 편집 인스턴스에만 가므로 사람이 화면을 옮기고(커서를 쥔다)
  // 다 고쳤다고 돌려준 뒤 AI 가 채운다. 끝에 마인드맵으로 돌아와 커서를 비운다
  const opened = await mcp('create_document', { title: 'show check', plugin: 'aic.mindmap' });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const chosen = await api(`/api/starts/${encodeURIComponent(opened.start)}/choose`, { title: opened.title });
  assert.equal(chosen.ok, true, JSON.stringify(chosen));
  const doc = chosen.start.document;
  let base = chosen.start.revision;
  const apply = async (steps) => {
    const r = await mcp('apply_operation', { document: doc, request_id: `op-${++mcpId}`, base_revision: base, steps, done: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    base = r.revision;
    return r;
  };
  const addScreen = async (pkg, title) => {
    const r = await mcp('add_instance', { document: doc, request_id: `add-${++mcpId}`, base_revision: base, package: pkg, title, done: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    base = r.revision;
    return r.instance;
  };
  const switchTo = async (to) => {
    const r = await api(`/api/documents/${doc}/switch`, { requestId: `sw-${++mcpId}`, base, to });
    assert.equal(r.switched, true, JSON.stringify(r));
    base = r.revision;
    const d = await api(`/api/documents/${doc}/cursor`, { action: 'done' });
    assert.equal(d.ok, true, JSON.stringify(d));
  };
  const mind = (await apply([{ op: 'node.add', as: '$r', input: { title: LANG === 'ko' ? '여행 계획' : 'Trip plan' } }, { op: 'node.add', as: '$a', input: { parent: '$r', title: LANG === 'ko' ? '숙소' : 'Lodging' } }, { op: 'node.add', as: '$b', input: { parent: '$r', title: LANG === 'ko' ? '교통' : 'Transport' } }])).ids;
  const treeId = await addScreen('aic.tree', LANG === 'ko' ? '할 일 나무' : 'Task tree');
  await switchTo(treeId);
  const tree = (await apply([{ op: 'node.add', as: '$r', input: { title: LANG === 'ko' ? '출시' : 'Release' } }, { op: 'node.add', as: '$a', input: { parent: '$r', title: LANG === 'ko' ? '설치 파일' : 'Installer' } }, { op: 'node.add', as: '$b', input: { parent: '$r', title: LANG === 'ko' ? '문서' : 'Docs' } }])).ids;
  const svgId = await addScreen('aic.svg', LANG === 'ko' ? '아이콘' : 'Icon');
  await switchTo(svgId);
  await apply([{ op: 'canvas.start', input: { sample: 'icon', reason: 'show check' } }]);
  const mindId = chosen.start.instance;
  await switchTo(mindId);
  const cursorHolder = async () => (await api(`/api/documents/${doc}/instances`)).cursor?.holder ?? null;
  assert.equal(await cursorHolder(), null, '처음에는 아무도 커서를 쥐지 않는다');
  const show = async (instance, records, said, zoom) => {
    const r = await mcp('show_on_screen', { document: doc, instance, records, said, ...(zoom ? { zoom } : {}) });
    assert.equal(r.ok, true, JSON.stringify(r));
    return r;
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
  const WIDE = { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false };
  await send('Emulation.setDeviceMetricsOverride', WIDE);
  await send('Page.navigate', { url: `${U}/#key=${keys.human}` });
  await waitFor(() => hostEval(`document.getElementById('workTitle').textContent === 'show check'`), '작업이 열림', 20000);
  let mm = await frameOf('aic.mindmap');
  await waitFor(() => evalIn(`document.body.textContent.includes(${JSON.stringify(LANG === 'ko' ? '숙소' : 'Lodging')})`, mm), '마인드맵이 그려짐', 15000);

  const visible = (selector) => hostEval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && el.getClientRects().length > 0; })()`);
  const bandText = () => hostEval(`document.querySelector('#aiShowBand .text')?.textContent ?? ''`);
  const rings = () => evalIn(`document.querySelectorAll('.ai-ring').length`, mm);
  const mindEmpty = `!!el.closest('#canvas') && (el.id === 'canvas' || el.tagName.toLowerCase() === 'svg')`;

  await step('AI 가 주 화면(마인드맵)의 가지를 보이면 팁 줄 아래 띠에 "AI: <말>" 이 [보기] 없이 보이고, 마인드맵이 그 가지를 칠한다', async () => {
    await show(mindId, [mind.$a], TEXT.lodging, true);
    await waitFor(() => visible('#aiShowBand'), '띠', 10000);
    assert.equal(await bandText(), `AI: ${TEXT.lodging}`);
    // 띠 전체의 글은 말과 × 뿐이다(빈 [보기] 자리에 "null" 이 보인 적이 있다)
    assert.equal(await hostEval(`document.getElementById('aiShowBand').textContent`), `AI: ${TEXT.lodging}×`);
    assert.equal(await hostEval(`document.querySelector('#aiShowBand .who').textContent`), 'AI');
    assert.equal(await visible('#aiShowBand [data-ai-show="view"]'), false, '주 화면의 것에는 [보기] 가 없다');
    assert.equal(await hostEval(`document.querySelector('#aiShowBand [data-ai-show="close"]').getAttribute('aria-label')`), TEXT.close);
    // 팁 줄과 커서 줄 사이, 플러그인 화면 위다
    assert.equal(await hostEval(`document.getElementById('aiShowBand').previousElementSibling.id`), 'tipLine');
    assert.equal(await hostEval(`document.getElementById('aiShowBand').nextElementSibling.id`), 'cursorNote');
    const below = await hostEval(`document.getElementById('main').getBoundingClientRect().top - document.getElementById('aiShowBand').getBoundingClientRect().bottom`);
    assert.ok(below >= -0.5, `플러그인 화면과 겹친다(${below}px)`);
    // 말은 글자로만 넣는다
    assert.equal(await hostEval(`document.querySelectorAll('#aiShowBand a, #aiShowBand img').length`), 0);
    await waitFor(async () => (await rings()) === 1, '마인드맵의 칠함', 10000);
    await shot(`${LANG}-main-1300`);
  });

  await step('마인드맵의 빈 곳을 누르면 칠한 것과 띠가 함께 사라진다', async () => {
    await clickEmpty(mm, `document.getElementById('view')`, mindEmpty);
    await waitFor(async () => (await rings()) === 0, '칠한 것이 사라짐', 5000);
    await waitFor(async () => !(await visible('#aiShowBand')), '띠가 닫힘', 5000);
  });

  await step('× 를 누르면 띠가 닫히고 마인드맵의 칠한 것도 지운다', async () => {
    await show(mindId, [mind.$b], TEXT.transport);
    await waitFor(async () => (await bandText()) === `AI: ${TEXT.transport}`, '새 띠', 10000);
    await waitFor(async () => (await rings()) === 1, '칠함', 10000);
    await hostClick('#aiShowBand [data-ai-show="close"]');
    await waitFor(async () => !(await visible('#aiShowBand')), '띠가 닫힘', 5000);
    await waitFor(async () => (await rings()) === 0, '칠한 것이 사라짐', 5000);
  });

  let treeFrame = null;
  await step('다른 화면(트리)의 것이면 [보기] 가 붙고, 주 화면은 그대로이며 칠하지 않는다', async () => {
    await show(treeId, [tree.$a], TEXT.install);
    await waitFor(async () => (await bandText()) === `AI: ${TEXT.install}`, '트리의 띠', 10000);
    assert.equal(await hostEval(`document.getElementById('aiShowBand').textContent`), `AI: ${TEXT.install}${TEXT.view}×`);
    assert.equal(await hostEval(`document.querySelector('#aiShowBand [data-ai-show="view"]').textContent`), TEXT.view);
    assert.equal(await hostEval('shownInstance'), mindId);
    await sleep(300);
    assert.equal(await rings(), 0, '주 화면에는 넘기지 않는다');
  });

  await step('[보기] 는 트리를 오른쪽 칸의 보기 탭으로 열고, 트리가 그 노드를 칠한다. 주 화면을 옮기지 않고 커서도 쥐지 않는다', async () => {
    await hostClick('#aiShowBand [data-ai-show="view"]');
    await waitFor(() => hostEval(`viewInstance?.id === ${JSON.stringify(treeId)} && sideTab === 'view' && !sideClosed()`), '보기 탭', 10000);
    treeFrame = await frameOf('aic.tree');
    await waitFor(() => evalIn(`document.querySelectorAll('.row.ai-show').length === 1`, treeFrame), '트리의 칠함', 10000);
    assert.equal(await evalIn(`document.querySelector('.row.ai-show').textContent.includes(${JSON.stringify(LANG === 'ko' ? '설치 파일' : 'Installer')})`, treeFrame), true);
    assert.equal(await hostEval('shownInstance'), mindId, '주 화면은 그대로다');
    assert.equal(await cursorHolder(), null, '커서를 쥐지 않는다');
    assert.equal(await hostEval(`document.getElementById('cursorBtn').textContent`), TEXT.edit);
    assert.equal(await visible('#aiShowBand'), true, '띠는 남는다');
    await shot(`${LANG}-view-tab-1300`);
  });

  await step('보기 탭의 트리에서 다른 곳을 누르면 칠한 것과 띠가 함께 사라진다', async () => {
    // 트리 칸 안이되 줄과 버튼, 입력 칸이 아닌 곳이다
    await clickEmpty(treeFrame, 'viewFrameEl', `!!el.closest('#stage') && !el.closest('.row, button, input, textarea, select, a, [data-ai-show]')`);
    await waitFor(() => evalIn(`document.querySelectorAll('.row.ai-show').length === 0`, treeFrame), '트리의 칠함이 사라짐', 5000);
    await waitFor(async () => !(await visible('#aiShowBand')), '띠가 닫힘', 5000);
  });

  let svgFrame = null;
  await step('ready 에 supports 를 밝히지 않은 화면(SVG 그림)에는 띠만 보이고 show 와 show-clear 를 보내지 않는다', async () => {
    await show(svgId, ['pt1'], TEXT.wing);
    await waitFor(async () => (await bandText()) === `AI: ${TEXT.wing}`, 'SVG 의 띠', 10000);
    await hostClick('#aiShowBand [data-ai-show="view"]');
    await waitFor(() => hostEval(`viewInstance?.id === ${JSON.stringify(svgId)} && viewFrameReady`), '보기 탭의 SVG', 10000);
    svgFrame = await frameOf('aic.svg');
    assert.equal(await hostEval('viewShowOk'), false, 'SVG 화면은 supports 를 밝히지 않는다');
    // 이제부터 SVG 화면이 받는 메시지를 적는다. 다음 보이기는 앞의 것을 바꾸므로 호스트는 show-clear 와 show 를 보낼 곳을 찾는다
    await evalIn(`window.__got = []; addEventListener('message', (e) => window.__got.push(e.data && e.data.event)); true`, svgFrame);
    await show(svgId, ['pt1', 'pt2'], TEXT.wing2);
    await waitFor(async () => (await bandText()) === `AI: ${TEXT.wing2}`, '바뀐 띠', 10000);
    await sleep(500);
    const got = await evalIn('window.__got', svgFrame);
    assert.deepEqual(got.filter((x) => x === 'show' || x === 'show-clear'), [], `SVG 화면이 받은 것: ${JSON.stringify(got)}`);
  });

  await step('다시 열면 GET .../show 로 2분 안의 가장 나중의 것을 띠에 다시 보인다', async () => {
    await send('Page.reload');
    await waitFor(() => hostEval(`document.getElementById('workTitle').textContent === 'show check'`), '작업이 다시 열림', 20000);
    await waitFor(async () => (await bandText()) === `AI: ${TEXT.wing2}`, '다시 연 띠', 10000);
    assert.equal(await visible('#aiShowBand [data-ai-show="view"]'), true);
  });

  // 위쪽 줄(93a453b)과 띠가 창 너비 안에 들어가는지. 띠의 글은 줄을 바꾸고 잘리지 않으며, 버튼은 창 안에 보인다
  const fits = () => hostEval(`(() => {
    const vw = document.documentElement.clientWidth;
    const out = [];
    if (document.documentElement.scrollWidth > vw) out.push('문서가 ' + (document.documentElement.scrollWidth - vw) + 'px 넘친다');
    const header = document.querySelector('header');
    if (header.scrollWidth > header.clientWidth) out.push('위쪽 줄 안이 넘친다');
    for (const el of header.querySelectorAll('button, #status')) {
      if (!el.getClientRects().length) continue;
      const r = el.getBoundingClientRect();
      if (r.right > vw + 0.5 || r.left < -0.5) out.push('위쪽 줄의 ' + (el.id || el.className) + ' 가 창 밖이다');
    }
    const band = document.getElementById('aiShowBand');
    const b = band.getBoundingClientRect();
    if (b.right > vw + 0.5) out.push('띠가 창 밖이다');
    const text = band.querySelector('.text');
    if (text.scrollWidth > text.clientWidth + 0.5) out.push('띠의 글이 잘린다');
    for (const el of band.querySelectorAll('button')) {
      const r = el.getBoundingClientRect();
      if (r.right > vw + 0.5 || r.width < 1) out.push('띠의 ' + el.getAttribute('data-ai-show') + ' 버튼이 창 밖이다');
    }
    return out;
  })()`);
  for (const [width, height] of [[390, 800], [768, 900], [1300, 900]]) {
    await step(`${width}px 창에서 위쪽 줄과 띠가 넘치지 않는다`, async () => {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await sleep(400);
      assert.equal(await visible('#aiShowBand'), true);
      assert.deepEqual(await fits(), []);
      const below = await hostEval(`document.getElementById('main').getBoundingClientRect().top - document.getElementById('aiShowBand').getBoundingClientRect().bottom`);
      assert.ok(below >= -0.5, `플러그인 화면과 겹친다(${below}px)`);
      const file = await shot(`${LANG}-band-${width}`);
      console.log(`      화면 사진: ${file}`);
    });
  }
  await send('Emulation.setDeviceMetricsOverride', WIDE);

  await step('화면에 스크립트 오류가 없다', async () => {
    assert.deepEqual(problems, []);
  });
} catch (e) {
  exitCode = 1;
  console.log(`중단: ${e.stack ?? e.message}`);
  // host.js 가 읽히지 않으면(스크립트 오류) 작업이 열리지 않는다. 그것부터 알 수 있게 화면의 상태를 적는다
  if (ws) console.log(`화면: ${await hostEval(`JSON.stringify({ title: document.getElementById('workTitle')?.textContent, status: document.getElementById('status')?.textContent, hostLoaded: typeof showHome === 'function' })`).catch((x) => x.message)}`);
} finally {
  console.log(`\n${results.filter((r) => r.startsWith('통과')).length} 통과, ${results.filter((r) => r.startsWith('실패')).length} 실패. 화면 사진: ${shots}`);
  await finish();
}
