// 팁 줄(rawdev 2026-11-26)을 실제 브라우저로 본다. npm test 에는 넣지 않는다.
//   node tests/browser/tips.check.mjs
// 빈 데이터 폴더로 aic start(소스)를 켜고, 화면을 열자마자 대표 팁이 보이는지, [다음] 과 [닫기], 12초마다 바뀌고 포커스가 있으면 멈추는지,
// AI 가 커서를 쥐면(사람이 기다리면) 닫은 줄이 다시 열리고 띠에 쥔 AI 대화의 이름이 나오는지, AI 가 tip 칸에 적은 팁이 "AI" 표시로 앞에 나오는지, 커서가 돌아오면 그
// 기다림 때문에 연 줄이 닫히는지, 좁은 창에서 넘치지 않는지 본다. 사람이 커서를 쥐면 팁 줄 바로 아래에 쥐고 있다는 줄이 보이고 요청 띠와 함께
// 남으며 [완료] 로만 사라지는지도 본다(rawdev 2026-12-07). Edge 나 Chrome 이 필요하다. 다른 곳에 있으면 AIC_BROWSER 에 경로를
// 적는다. 포트는 AIC_PORT(기본 4451)와 그다음 번호(브라우저 조종)를 쓴다. 화면 사진은 AIC_SHOTS 폴더에 남긴다.
import '../test-env.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.AIC_PORT ?? 4451);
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-tips-'));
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

// host.js 의 AIC 에 든 팁과 같은 차례다
const BUILTIN = [
  'AI 에게 지금 작업에 더 쓸 만한 플러그인을 물어보세요.',
  '다른 플러그인을 이 작업에 더하려면 AI 에게 "마인드맵을 더해 줘" 처럼 말하세요.',
  '화면에서 무엇을 고르면 AI 에게 말할 칸이 나타납니다. 고른 것에 대해 바로 AI 에게 말할 수 있습니다.',
  'Claude Code 와 Codex 가 아닌 대화창에서는 화면에서 보낸 것이 AI 에게 저절로 전달되지 않습니다. 보낸 뒤 대화창에서 AI 에게 "화면에서 보낸 것 읽어 줘" 라고 말하세요.',
  '이 컴퓨터에 맞는 플러그인이 없으면 AI 에게 등록 사이트에서 찾아 달라고 하세요.',
];

try {
  await waitFor(() => fs.existsSync(path.join(data, 'keys.json')) && coreOut.includes('Press Ctrl+C to stop.'), '코어', 60000);
  const keys = JSON.parse(fs.readFileSync(path.join(data, 'keys.json'), 'utf8'));
  const api = async (p, body) => {
    const res = await fetch(`${U}${p}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${keys.human}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return res.json();
  };
  // 처음부터 켜져 있는 커서 넘기기를 끈 AIC 에서 요청 띠를 본다(cursor.md 6절 8번)
  await api('/api/settings/cursor', { toAi: false });
  let mcpSession = null;
  let mcpId = 0;
  /** AI 키로 MCP 도구를 부른다. 처음 부를 때 세션을 연다. */
  const mcp = async (tool, args) => {
    const headers = { authorization: `Bearer ${keys.ai}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (!mcpSession) {
      const init = await fetch(`${U}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpId, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'tips-check', version: '1' } } }) });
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
  const opened = await mcp('create_document', { title: '팁 확인', plugin: 'aic.story' });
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
  await send('Page.navigate', { url: `${U}/#key=${keys.human}` });
  await waitFor(() => hostEval(`document.getElementById('status').textContent !== '연결하는 중'`), '화면', 15000);
  await waitFor(() => hostEval(`document.getElementById('workTitle').textContent === '팁 확인'`), '작업이 열림', 15000);
  const visible = (selector) => hostEval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && el.getClientRects().length > 0; })()`);
  const tipText = () => hostEval(`document.getElementById('tipText').textContent`);
  const tipFrom = () => hostEval(`document.getElementById('tipFrom').textContent`);

  await step('화면을 열자마자 팁 줄이 기다림 상자 아래, 플러그인 화면 위에 보이고 첫 대표 팁을 "AIC" 표시로 보인다', async () => {
    await waitFor(() => visible('#tipLine'), '팁 줄', 10000);
    assert.equal(await tipText(), BUILTIN[0]);
    assert.equal(await tipFrom(), 'AIC');
    assert.equal(await hostEval(`document.getElementById('tipLine').getAttribute('role')`), 'note');
    // 레이아웃의 한 줄이다. 기다림 상자 바로 뒤에 있고, 플러그인 화면(#main)은 그 아래에서 시작한다
    assert.equal(await hostEval(`document.getElementById('waitBox').nextElementSibling.id`), 'tipLine');
    const gap = await hostEval(`document.getElementById('main').getBoundingClientRect().top - document.getElementById('tipLine').getBoundingClientRect().bottom`);
    assert.ok(gap >= -0.5, `플러그인 화면과 겹친다(${gap}px)`);
    assert.equal(await hostEval(`getComputedStyle(document.getElementById('tipLine')).position`), 'static');
    // 글은 글자로만 넣는다
    assert.equal(await hostEval(`document.querySelectorAll('#tipLine a').length`), 0);
    await shot('01-처음-팁');
  });

  await step('[다음] 은 바로 다음 대표 팁이고, 화면을 열 때 연 줄은 대표 팁 셋을 돈다', async () => {
    await hostClick('#tipLine [data-tip="next"]');
    assert.equal(await tipText(), BUILTIN[1]);
    await hostClick('#tipLine [data-tip="next"]');
    assert.equal(await tipText(), BUILTIN[2]);
    await hostClick('#tipLine [data-tip="next"]');
    assert.equal(await tipText(), BUILTIN[0], '셋째 다음은 처음 것이다');
  });

  await step('포커스가 줄에 있으면 12초가 지나도 바꾸지 않고, 포커스가 없으면 12초마다 다음 팁으로 바꾼다', async () => {
    await hostEval(`document.querySelector('#tipLine [data-tip="next"]').click(), true`); // BUILTIN[1] 이 되고 시계가 새로 돈다
    assert.equal(await tipText(), BUILTIN[1]);
    await hostEval(`document.querySelector('#tipLine [data-tip="next"]').focus(), true`);
    await sleep(13000);
    assert.equal(await tipText(), BUILTIN[1], '포커스가 있는 동안 그대로다');
    await hostEval(`document.activeElement.blur(), true`);
    await waitFor(async () => (await tipText()) === BUILTIN[2], '포커스를 뗀 뒤 다음 팁', 14000);
  });

  await step('[닫기] 를 누르면 줄이 닫힌다', async () => {
    await hostClick('#tipLine [data-tip="close"]');
    await waitFor(async () => !(await visible('#tipLine')), '줄이 닫힘');
    await sleep(500);
    assert.equal(await visible('#tipLine'), false, '닫은 뒤 다시 열리지 않는다');
  });

  await step('AI 가 커서를 쥐면(사람이 기다리면) 닫은 줄이 다시 열리고, 기다림 상자도 보인다', async () => {
    const r = await mcp('apply_operation', { document: doc, request_id: 'tip-ai-1', base_revision: base, steps: [{ op: 'node.add', input: { name: '철수' } }] });
    assert.equal(r.ok, true, JSON.stringify(r));
    base = r.revision;
    await waitFor(() => visible('[data-cursor="working"]'), 'AI 작업 중 띠', 10000);
    // 띠의 맨 앞에는 커서를 쥔 AI 대화의 이름이 나온다(032 33절 12번). 이 MCP 연결의 clientInfo.name 이 tips-check 이고 그 앱의 첫 연결이다
    assert.equal(await hostEval(`document.querySelector('[data-cursor="working"]').textContent`), 'tips-check (conversation 1) 작업 중');
    await waitFor(() => visible('#tipLine'), '기다리는 동안의 팁 줄', 10000);
    assert.equal(await visible('#waitBox'), true);
    // 지난번에 보인 팁의 다음 것부터 AIC 의 팁 전체를 돈다
    assert.equal(await tipText(), BUILTIN[3]);
    assert.equal(await tipFrom(), 'AIC');
    await shot('02-기다리는-동안');
  });

  await step('AI 가 tip 칸에 적은 팁은 바로 "AI" 표시로 보이고, 차례에서 AIC 의 팁보다 앞이다', async () => {
    await mcp('read_concept', { document: doc, tip: '이 이야기에는 인물 관계를 보는 마인드맵을\n더해 보라고 AI 에게 말해 보세요' });
    await waitFor(async () => (await tipFrom()) === 'AI', 'AI 의 팁', 10000);
    assert.equal(await tipText(), '이 이야기에는 인물 관계를 보는 마인드맵을 더해 보라고 AI 에게 말해 보세요');
    assert.match(await hostEval(`document.getElementById('tipFrom').title`), /AI 가 보낸 팁/);
    await mcp('read_changes', { document: doc, tip: '두 번째 AI 팁' });
    await waitFor(async () => (await tipText()) === '두 번째 AI 팁', '두 번째 AI 팁', 10000);
    // 차례: AI 의 팁(최근 것 먼저) 다음에 AIC 의 팁
    await hostClick('#tipLine [data-tip="next"]');
    assert.equal(await tipText(), '이 이야기에는 인물 관계를 보는 마인드맵을 더해 보라고 AI 에게 말해 보세요');
    assert.equal(await tipFrom(), 'AI');
    await hostClick('#tipLine [data-tip="next"]');
    assert.equal(await tipText(), BUILTIN[0]);
    assert.equal(await tipFrom(), 'AIC');
    await shot('03-AI-팁');
  });

  await step('좁은 창에서 팁 줄이 가로로 넘치지 않고 글은 두 줄까지만 보인다', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: false });
    await mcp('read_concept', { document: doc, tip: `아주 긴 팁입니다 ${'가나다라마바사 '.repeat(14)}` });
    await waitFor(async () => (await tipText()).startsWith('아주 긴 팁입니다'), '긴 팁', 10000);
    await sleep(300);
    const over = await hostEval(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
    assert.ok(over <= 0, `가로로 ${over}px 넘친다`);
    const lines = await hostEval(`(() => { const el = document.getElementById('tipText'); return Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)); })()`);
    assert.ok(lines <= 2, `${lines} 줄로 보인다`);
    assert.ok(await hostEval(`document.getElementById('tipText').scrollHeight > document.getElementById('tipText').clientHeight`), '넘친 글은 잘려 있다');
    await shot('04-좁은-창');
    // 짧은 팁으로 바뀌어도 줄의 높이가 같아 아래의 플러그인 화면이 움직이지 않는다
    const lineHeight = () => hostEval(`document.getElementById('tipLine').getBoundingClientRect().height`);
    const viewTop = () => hostEval(`document.getElementById('view').getBoundingClientRect().top`);
    const [longH, longTop] = [await lineHeight(), await viewTop()];
    await mcp('read_concept', { document: doc, tip: '짧은 팁' });
    await waitFor(async () => (await tipText()) === '짧은 팁', '짧은 팁', 10000);
    await sleep(300);
    assert.equal(await lineHeight(), longH, '팁 줄의 높이가 팁의 길이에 따라 바뀐다');
    assert.equal(await viewTop(), longTop, '플러그인 화면이 움직인다');
    await send('Emulation.setDeviceMetricsOverride', WIDE);
  });

  await step('AI 가 커서를 돌려주면(기다림이 끝나면) 그 기다림 때문에 연 줄이 닫힌다', async () => {
    const r = await mcp('read_changes', { document: doc, done: true });
    assert.equal(typeof r, 'string');
    await waitFor(async () => !(await visible('[data-cursor="working"]')), '커서가 돌아옴', 10000);
    await waitFor(async () => !(await visible('#tipLine')), '팁 줄이 닫힘', 10000);
    assert.equal(await visible('#waitBox'), false);
  });

  await step('다시 열면 앞에서 닫았어도 화면을 열 때 대표 팁을 보인다(닫기는 저장하지 않는다)', async () => {
    await send('Page.reload');
    await waitFor(() => hostEval(`document.getElementById('workTitle').textContent === '팁 확인'`), '작업이 다시 열림', 15000);
    await waitFor(() => visible('#tipLine'), '팁 줄', 10000);
    // AI 의 팁(최근 것 먼저)이 앞이다
    assert.equal(await tipFrom(), 'AI');
    assert.equal(await tipText(), '짧은 팁');
  });

  // 사람이 쥔 커서의 한 줄(rawdev 2026-12-07 "현재 팁보여주는 화면 바로 밑에 현재 편집권를 쥐고 있고 자동으로 ai에게 넘어가지 않는다고 말해주는게
  // 좋을 것 같아"). 옮기기를 고르면 커서를 쥐고 사람의 커서는 시간이 지나도 돌아가지 않아, 위쪽 줄의 [완료] 만 보고는 쥔 줄 몰랐다
  const CURSOR_NOTE = '지금 이 작업의 커서를 쥐고 있습니다. 쥐고 있는 동안 AI 는 고칠 수 없고, 커서는 저절로 AI 에게 넘어가지 않습니다. 다 고쳤으면 [완료] 를 누르세요.';
  const noteText = () => hostEval(`document.getElementById('cursorNote').textContent`);
  await step('사람이 [고치기] 로 커서를 쥐면 팁 줄 바로 아래에 커서를 쥐고 있다는 줄이 보이고, 닫기 버튼은 없다', async () => {
    assert.equal(await visible('#cursorNote'), false, '쥐기 전에는 없다');
    await hostClick('#cursorBtn');
    await waitFor(() => visible('#cursorNote'), '커서를 쥔 줄', 10000);
    assert.equal(await noteText(), CURSOR_NOTE);
    assert.equal(await hostEval(`document.getElementById('cursorBtn').textContent`), '완료', '글 속의 버튼 이름과 위쪽 줄의 버튼 이름이 같다');
    // 사이의 숨긴 줄(AI 가 보인 곳의 띠)은 건너뛰고 본다
    assert.equal(await hostEval(`(() => { let e = document.getElementById('tipLine').nextElementSibling; while (e && e.hidden) e = e.nextElementSibling; return e && e.id; })()`), 'cursorNote');
    const gap = await hostEval(`document.getElementById('cursorNote').getBoundingClientRect().top - document.getElementById('tipLine').getBoundingClientRect().bottom`);
    assert.ok(Math.abs(gap) <= 0.5, `팁 줄 바로 아래가 아니다(${gap}px)`);
    const below = await hostEval(`document.getElementById('main').getBoundingClientRect().top - document.getElementById('cursorNote').getBoundingClientRect().bottom`);
    assert.ok(below >= -0.5, `플러그인 화면과 겹친다(${below}px)`);
    assert.equal(await hostEval(`document.querySelectorAll('#cursorNote button, #cursorNote a').length`), 0, '닫기 버튼이 없다');
    await shot('05-커서를-쥠');
    await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await sleep(300);
    // 줄 자신이 넘치지 않고 글이 감싸지는지 본다. 화면 전체가 옆으로 넘치지 않는지는 앞의 좁은 창 단계가 본다(위쪽 줄의 버튼 묶음이 줄을 바꾼다)
    const fit = await hostEval(`(() => { const el = document.getElementById('cursorNote'); const r = el.getBoundingClientRect(); return { inside: r.right <= document.documentElement.clientWidth + 0.5, cut: el.scrollWidth > el.clientWidth, lines: Math.round((r.height - 11) / parseFloat(getComputedStyle(el).lineHeight)) }; })()`);
    assert.equal(fit.inside, true, '줄이 창 밖으로 나간다');
    assert.equal(fit.cut, false, '줄의 글이 잘린다');
    assert.ok(fit.lines >= 2, `좁은 창에서 글을 감싼다(${fit.lines})`);
    await shot('06-커서를-쥠-좁은-창');
    await send('Emulation.setDeviceMetricsOverride', WIDE);
  });

  await step('쥐고 있는 동안 AI 가 고치려 하면 요청 띠가 함께 보이고 줄은 그대로다. [지금은 안 됨] 뒤에도 남는다', async () => {
    const r = await mcp('apply_operation', { document: doc, request_id: 'tip-ai-2', base_revision: base, steps: [{ op: 'node.add', input: { name: '영희' } }] });
    assert.notEqual(r.ok, true, JSON.stringify(r));
    await waitFor(() => visible('#band [data-cursor="allow"]'), '요청 띠', 10000);
    assert.equal(await visible('#cursorNote'), true);
    assert.equal(await noteText(), CURSOR_NOTE);
    await shot('07-요청-띠와-함께');
    await hostClick('#band [data-cursor="decline"]');
    await waitFor(async () => !(await visible('#band [data-cursor="allow"]')), '요청 띠가 닫힘', 10000);
    assert.equal(await visible('#cursorNote'), true, '아직 쥐고 있다');
  });

  await step('팁 줄을 닫아도 같은 곳에 남고, [완료] 를 누르면 사라진다', async () => {
    await hostClick('#tipLine [data-tip="close"]');
    await waitFor(async () => !(await visible('#tipLine')), '팁 줄이 닫힘');
    assert.equal(await visible('#cursorNote'), true);
    const below = await hostEval(`document.getElementById('main').getBoundingClientRect().top - document.getElementById('cursorNote').getBoundingClientRect().bottom`);
    assert.ok(Math.abs(below) <= 0.5, `플러그인 화면 바로 위가 아니다(${below}px)`);
    await shot('08-팁-없이');
    await hostClick('#cursorBtn');
    await waitFor(async () => !(await visible('#cursorNote')), '커서를 돌려주면 사라짐', 10000);
    assert.equal(await hostEval(`document.getElementById('cursorBtn').textContent`), '고치기');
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
