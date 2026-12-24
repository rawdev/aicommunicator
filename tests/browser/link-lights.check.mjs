// 위쪽 줄의 외부 연결 표시(external-links.md 11절 6번, rawdev 2026-12-05 "플러그인 이름 + 녹색등, 검은색 등 정도면 될것 같아 tooltip으로 자세히
// 보여주고")를 실제 브라우저로 본다. npm test 에는 넣지 않는다.
//   node tests/browser/link-lights.check.mjs
// 시험용 외부 연결 서버(tests/fixtures/link-server-http.ts)를 따로 켜고, 빈 데이터 폴더에 그 서버를 가리키는 연결 정의와 인증 정보를 쓴 뒤
// aic start(소스)를 켠다. AI 키로 MCP 도구를 불러 결과물을 만들고 외부 연결로 보낸다. 표시가 주고받는 동안과 끝난 뒤 10초 동안 녹색이고 그 뒤
// 검은색으로 바뀌는지, aria-label 과 설명(title)의 글, 설명과 표시에 주소와 키와 제조사의 글이 없는지, 어두운 화면에서 검은 등의 테두리가 보이는지,
// 실패해도 색은 같고 설명에 실패라고 적는지, 겹친 호출은 마지막 끝부터 시간을 재는지, 누르면 그 연결의 외부 연결 화면을 보기로 여는지 본다.
// 처음 10초는 실제 시간으로 보고, 그 뒤는 linkLightHoldMs 를 줄여 본다. Edge 나 Chrome 이 필요하다. 포트는 AIC_PORT(기본 4395)와 그다음
// 번호(브라우저 조종)를 쓴다. 화면 사진은 AIC_SHOTS 폴더에 남긴다.
import '../test-env.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.AIC_PORT ?? 4395);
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

/** 표시와 설명에 나오면 안 되는 글. 연결 주소와 물음표 뒤, 인증 정보의 헤더, 제조사가 돌려준 오류의 글이다. */
const SECRETS = ['URL-SECRET-1', 'HEADER-SECRET-4', 'VENDOR-TEXT-6', '127.0.0.1', 'token=', 'http', '/mcp'];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-link-lights-'));
const data = path.join(tmp, 'data');
fs.mkdirSync(data, { recursive: true });
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(shots, { recursive: true });

// 시험용 외부 연결 서버. 첫 줄이 { url } 이고, 그 뒤 표준 입력의 한 줄 명령마다 한 줄로 답한다
const tool = spawn(process.execPath, ['--import', 'tsx', 'tests/fixtures/link-server-http.ts'], { cwd: root, stdio: ['pipe', 'pipe', 'inherit'] });
const toolLines = readline.createInterface({ input: tool.stdout });
const toolReplies = [];
let toolWaiter = null;
toolLines.on('line', (line) => {
  toolReplies.push(JSON.parse(line));
  toolWaiter?.();
});
async function toolReply() {
  while (toolReplies.length === 0) await new Promise((r) => (toolWaiter = r));
  toolWaiter = null;
  return toolReplies.shift();
}
async function toolCommand(cmd) {
  tool.stdin.write(`${JSON.stringify(cmd)}\n`);
  const r = await toolReply();
  assert.equal(r.ok, true, JSON.stringify(r));
}
const { url: toolUrl } = await toolReply();
fs.writeFileSync(path.join(data, 'connections.json'), `${JSON.stringify({ 'vendor-x': { transport: 'http', url: `${toolUrl}?token=URL-SECRET-1`, title: '기록 도구' } }, null, 2)}\n`);
fs.writeFileSync(path.join(data, 'secrets.json'), `${JSON.stringify({ 'vendor-x': { headers: { 'X-Api-Key': 'HEADER-SECRET-4' } } }, null, 2)}\n`, { mode: 0o600 });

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
  // 표준 입력을 닫으면 시험용 서버가 스스로 끈다
  tool.stdin.end();
  setTimeout(() => {
    tool.kill();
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
    await sleep(50);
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
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 880 });
}
/** 화면 전체와, 표시가 있으면 위쪽 줄의 그 부분을 두 배로 키운 사진. */
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(r.data, 'base64'));
  const box = await hostEval(`(() => { const el = document.getElementById('linkLights'); if (!el || el.hidden) return null; const r = el.getBoundingClientRect(); return { x: Math.max(0, r.left - 160), y: Math.max(0, r.top - 6), width: r.width + 260, height: r.height + 12 }; })()`).catch(() => null);
  if (box) {
    const z = await send('Page.captureScreenshot', { format: 'png', clip: { ...box, scale: 3 } });
    fs.writeFileSync(path.join(shots, `${name}-확대.png`), Buffer.from(z.data, 'base64'));
  }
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
  /** AI 키로 MCP 도구를 부른다. 처음 부를 때 세션을 연다. 글의 첫 JSON 만 읽는다(begin_generation 은 뒤에 재료 글이 붙는다). */
  const mcp = async (name, args) => {
    const headers = { authorization: `Bearer ${keys.ai}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (!mcpSession) {
      const init = await fetch(`${U}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpId, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'link-lights-check', version: '1' } } }) });
      mcpSession = init.headers.get('mcp-session-id');
      await init.text();
      await (await fetch(`${U}/mcp`, { method: 'POST', headers: { ...headers, 'mcp-session-id': mcpSession }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) })).text();
    }
    const r = await fetch(`${U}/mcp`, { method: 'POST', headers: { ...headers, 'mcp-session-id': mcpSession }, body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpId, method: 'tools/call', params: { name, arguments: args } }) });
    const j = await r.json();
    if (j.error) throw new Error(JSON.stringify(j.error));
    const text = j.result.content[0].text;
    return text.startsWith('{') ? JSON.parse(text.split('\n\nMaterial text\n')[0]) : text;
  };
  let rq = 0;
  const rid = () => `lights-${(rq += 1)}`;

  // 작업 하나와 결과물, 외부 연결 인스턴스를 만들고 사람이 옮기기에 동의한다(AI 가 열고 사람이 고른 것처럼)
  const opened = await mcp('create_document', { title: '외부 연결 표시 확인', plugin: 'aic.story' });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const chosen = await api(`/api/starts/${encodeURIComponent(opened.start)}/choose`, { title: opened.title });
  assert.equal(chosen.ok, true, JSON.stringify(chosen));
  const doc = chosen.start.document;
  const rows = await mcp('apply_operation', {
    document: doc,
    request_id: rid(),
    base_revision: chosen.start.revision,
    steps: [
      { op: 'row.add', as: '$a', input: { list: 'scene', lines: ['영희가 도착한다'] } },
      { op: 'row.add', as: '$b', input: { list: 'scene', lines: ['떠올린다'] } },
    ],
  });
  assert.equal(rows.ok, true, JSON.stringify(rows));
  const begun = await mcp('begin_generation', { document: doc, request_id: rid(), base_revision: rows.revision });
  const finished = await mcp('finish_generation', { document: doc, generation: begun.generation, body: `<<${rows.ids.$a}>>\n영희가 역에 닿았다\n\n<<${rows.ids.$b}>>\n여름을 떠올린다` });
  assert.equal(finished.ok, true, JSON.stringify(finished));
  const added = await mcp('add_instance', { document: doc, request_id: rid(), base_revision: begun.revision, connection: 'vendor-x' });
  assert.equal(added.ok, true, JSON.stringify(added));
  const linkInstance = added.instance;
  const switchTo = async (to) => {
    const proposed = await mcp('propose_switch', { document: doc, request_id: rid(), base_revision: (await api(`/api/documents/${doc}/instances`)).latest, to, reason: '확인' });
    assert.equal(proposed.ok, true, JSON.stringify(proposed));
    // 사람의 화면이 열려 있지 않으면 코어가 바로 옮긴다
    if (proposed.proposal.status === 'committed') return;
    const agreed =await api(`/api/documents/${doc}/switch`, { proposal: proposed.proposal.id, action: 'agree', base: (await api(`/api/documents/${doc}/instances`)).latest, requestId: rid() });
    assert.equal(agreed.switched, true, JSON.stringify(agreed));
  };
  await switchTo(linkInstance);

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
  await send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await send('Page.navigate', { url: `${U}/#key=${keys.human}` });
  await waitFor(() => hostEval(`document.getElementById('status').textContent !== '연결하는 중'`), '화면', 15000);
  await waitFor(() => hostEval(`document.getElementById('workTitle').textContent === '외부 연결 표시 확인'`), '작업이 열림', 15000);

  const light = () =>
    hostEval(`(() => {
      const box = document.getElementById('linkLights');
      const el = box.querySelector('[data-link-light="vendor-x"]');
      if (box.hidden || !el) return null;
      const lamp = getComputedStyle(el.querySelector('.lamp'));
      return { talking: el.dataset.talking, label: el.getAttribute('aria-label'), tip: el.title, name: el.querySelector('.name').textContent, html: box.outerHTML, background: lamp.backgroundColor, border: lamp.borderTopColor, borderWidth: lamp.borderTopWidth, animation: lamp.animationName, groupLabel: box.getAttribute('aria-label'), afterWatch: box.nextElementSibling?.id ?? null };
    })()`);
  const noSecrets = (l) => {
    for (const s of SECRETS) assert.ok(!(l.tip + l.label + l.html).includes(s), `표시에 ${s} 가 있다: ${l.tip}`);
  };
  const GREEN = 'rgb(31, 157, 85)';
  const GREEN_DARK = 'rgb(63, 207, 110)';
  const BLACK = 'rgb(17, 17, 17)';

  await step('주고받은 적도 없고 화면이 밝힌 연결도 없으면 표시가 없다', async () => {
    assert.equal(await hostEval(`document.getElementById('linkLights').hidden`), true);
  });

  let sentAt = 0;
  await step('AI 가 보내는 동안: 연결의 title 이름 옆의 등이 녹색이고, 설명에 지금 주고받는 중이라고 적는다', async () => {
    // 보내기 응답을 2.5초 잡아 주고받는 동안을 본다
    await toolCommand({ nextSend: { kind: 'done', delayMs: 2500 } });
    const sending = mcp('send_artifact', { document: doc, request_id: rid(), artifact: finished.artifact, label: '수채화' });
    const l = await waitFor(async () => {
      const x = await light();
      return x && x.tip.includes('하는 일: 보내기') && x.tip.includes('지금 바깥 도구와 주고받는 중입니다') ? x : null;
    }, '보내는 중의 표시');
    assert.equal(l.talking, 'true');
    assert.equal(l.name, '기록 도구', '플러그인이 밝히지 않은 연결은 연결의 title 이다');
    assert.equal(l.label, '기록 도구: 바깥 도구와 주고받는 중');
    assert.equal(l.background, GREEN);
    assert.equal(l.groupLabel, '외부 연결 표시');
    assert.equal(l.afterWatch, 'watchState', '눈과 받는 대화 버튼의 바로 앞(왼쪽)에 있다');
    assert.match(l.tip, /결과: 진행 중/);
    noSecrets(l);
    await shot('01-녹색-보내는-중');
    const r = await sending;
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.transmission.status, 'done');
    sentAt = Date.now();
  });

  await step('보내기가 끝난 뒤에도 10초 동안은 녹색이고, 설명에 연결 이름과 title, 하는 일, 시작한 쪽, 때, 결과가 있고 주소와 키는 없다', async () => {
    const l = await waitFor(async () => {
      const x = await light();
      return x && x.tip.includes('결과: 성공') ? x : null;
    }, '끝난 뒤의 표시');
    assert.equal(l.talking, 'true');
    assert.equal(l.background, GREEN);
    assert.equal(l.label, '기록 도구: 바깥 도구와 주고받는 중');
    const lines = l.tip.split('\n');
    assert.equal(lines[0], '기록 도구');
    assert.equal(lines[1], '연결: vendor-x (기록 도구)');
    assert.match(lines[2], /^마지막으로 주고받은 때: \S/);
    assert.deepEqual(lines.slice(3), ['하는 일: 보내기', '시작한 쪽: AI', '결과: 성공']);
    assert.equal(l.animation, 'none', '계속 움직이지 않는다');
    noSecrets(l);
    await shot('02-녹색-끝난-뒤');
  });

  await step('마지막 호출이 끝나고 10초가 지나면 검은색이 되고, aria-label 은 쉬는 중이다(실제 시간)', async () => {
    const l = await waitFor(async () => {
      const x = await light();
      return x && x.talking === 'false' ? x : null;
    }, '검은색', 15000);
    const took = Date.now() - sentAt;
    assert.ok(took >= 8500 && took <= 12500, `끝난 뒤 ${took}ms 만에 검은색이 되었다`);
    assert.equal(l.background, BLACK);
    assert.equal(l.border, 'rgb(107, 114, 128)');
    assert.equal(l.label, '기록 도구: 쉬는 중');
    assert.match(l.tip, /결과: 성공/, '검은색이 되어도 설명은 마지막 호출을 적는다');
    noSecrets(l);
    console.log(`      끝난 뒤 ${took}ms 만에 검은색`);
    await shot('03-검은색');
  });

  await step('어두운 화면에서는 검은 등에 밝은 테두리가 있어 보인다', async () => {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await sleep(200);
    const l = await light();
    assert.equal(l.background, BLACK);
    assert.equal(l.border, 'rgb(201, 209, 217)');
    assert.equal(l.borderWidth, '1px');
    await shot('04-검은색-어두운-화면');
  });

  await step('시험은 녹색을 유지하는 시간을 줄인다. 실패한 보내기도 같은 녹색이고 설명에 실패라고 적으며 제조사의 글은 없다. 줄인 시간 뒤 검은색이다', async () => {
    await hostEval(`linkLightHoldMs = 1500`);
    await toolCommand({ nextSend: { kind: 'error', error: 'TOOL_FAILURE', message: 'VENDOR-TEXT-6 제조사가 쓴 글' } });
    await mcp('send_artifact', { document: doc, request_id: rid(), artifact: finished.artifact, label: '유화' });
    const ended = Date.now();
    const l = await waitFor(async () => {
      const x = await light();
      return x && x.tip.includes('결과: 실패') ? x : null;
    }, '실패한 보내기의 표시');
    assert.equal(l.talking, 'true');
    assert.equal(l.background, GREEN_DARK, '실패해도 색은 같다(어두운 화면의 녹색)');
    noSecrets(l);
    await shot('05-녹색-실패-어두운-화면');
    await waitFor(async () => (await light())?.talking === 'false', '줄인 시간 뒤 검은색', 5000);
    const took = Date.now() - ended;
    assert.ok(took < 4000, `${took}ms`);
    assert.match((await light()).tip, /결과: 실패/);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  });

  await step('겹친 호출: 하나가 끝나도 다른 것이 주고받는 동안은 녹색이고, 녹색을 유지하는 시간은 마지막 끝부터 잰다(알림을 화면에 직접 넣는다)', async () => {
    const ev = (call, phase, ok = null) => JSON.stringify(JSON.stringify({ call, phase, connection: 'vendor-x', title: '기록 도구', plugin: null, action: 'observe', by: 'person', ok, at: new Date().toISOString() }));
    await hostEval(`onLinkActivity(${ev('t1', 'start')}); onLinkActivity(${ev('t2', 'start')}); onLinkActivity(${ev('t1', 'end', true)})`);
    let l = await light();
    assert.equal(l.talking, 'true');
    assert.match(l.tip, /지금 바깥 도구와 주고받는 중입니다/);
    await sleep(2000);
    l = await light();
    assert.equal(l.talking, 'true', '유지하는 시간이 지나도 t2 가 주고받는 중이다');
    assert.match(l.tip, /시작한 쪽: 사람/);
    await hostEval(`onLinkActivity(${ev('t2', 'end', true)})`);
    await sleep(800);
    assert.equal((await light()).talking, 'true', '마지막 끝부터 잰다');
    await waitFor(async () => (await light())?.talking === 'false', '마지막 끝 뒤 검은색', 3000);
    // 끝을 받은 호출의 늦은 시작은 다시 녹색으로 만들지 않는다
    await hostEval(`onLinkActivity(${ev('t2', 'start')})`);
    assert.equal((await light()).talking, 'false');
  });

  await step('누르면 그 연결의 외부 연결 화면을 보기로 연다. 이미 주 화면이면 아무것도 하지 않는다', async () => {
    let l = await light();
    assert.doesNotMatch(l.tip, /누르면/, '외부 연결 화면이 이미 주 화면이면 누르라고 적지 않는다');
    await hostClick('[data-link-light="vendor-x"]');
    await sleep(300);
    assert.equal(await hostEval(`viewInstance?.id ?? null`), null, '외부 연결 화면이 이미 주 화면이다');
    const story = (await api(`/api/documents/${doc}/instances`)).instances.find((i) => i.package === 'aic.story').id;
    await switchTo(story);
    await waitFor(() => hostEval(`shownInstance === ${JSON.stringify(story)}`), '주 화면이 스토리', 10000);
    l = await waitFor(async () => {
      const x = await light();
      return x && x.tip.endsWith('누르면 이 연결의 외부 연결 화면(실행 기록)을 엽니다') ? x : null;
    }, '누르라는 설명');
    await hostClick('[data-link-light="vendor-x"]');
    await waitFor(() => hostEval(`viewInstance?.id === ${JSON.stringify(linkInstance)}`), '보기에 외부 연결 화면', 10000);
    l = await light();
    noSecrets(l);
    await shot('06-누르면-보기');
  });

  await step('화면 오류가 없다', async () => {
    assert.deepEqual(problems, []);
  });
} catch (e) {
  exitCode = 1;
  console.log(`실패  준비: ${e.stack ?? e.message}`);
} finally {
  console.log(`\n${results.filter((r) => r.startsWith('통과')).length}개 통과, ${results.filter((r) => r.startsWith('실패')).length}개 실패. 화면 사진: ${shots}`);
  await finish();
}
