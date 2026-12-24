// 받는 대화(chat-receiver.md 6절)를 실제 코어와 브라우저로 본다. npm test 에는 넣지 않는다.
//   node tests/browser/receiver.check.mjs
// 빈 데이터 폴더로 aic start(소스)를 켜고, AI 대화는 흉내(대화의 번호를 머리글로 싣는 MCP 연결과 aic bridge 가 여는 알림 연결)로 둘을 붙인다. 실제 Claude 와
// Codex 는 부르지 않는다. 위쪽 줄의 버튼과 목록을 눌러 자동 표시, 고르기, 키보드와 초점, 선택을 보낸 뒤의 글, 고른 대화가 닫혔을 때의 경고, 자동으로
// 되돌리기, 좁은 창, 영어 화면을 본다. 눈과 버튼을 합친 것(rawdev 2026-12-24)도 본다: 받을 대화가 없을 때의 버튼, 목록, 보낸 뒤의 글, AI 가
// 다른 작업에 있을 때, 목록에 없는 AI 가 지켜볼 때, 눈이 남는 원격 화면. Edge 나 Chrome 이 필요하다. 포트는 AIC_PORT(기본 4531)와 그다음 번호(브라우저 조종)를 쓴다. 화면 사진은
// AIC_SHOTS 폴더에 남긴다.
import '../test-env.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.AIC_PORT ?? 4531);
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-receiver-check-'));
const data = path.join(tmp, 'data');
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(shots, { recursive: true });
const core = spawn(process.execPath, ['--import', 'tsx', 'packages/cli/src/aic.ts', 'start', '--port', String(PORT), '--data', data], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, AIC_NO_BROWSER: '1', AIC_LANG: 'ko' } });
let coreOut = '';
core.stdout.on('data', (c) => (coreOut += c));
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, '--window-size=1300,900', 'about:blank'], { stdio: 'ignore' });

let exitCode = 0;
let passed = 0;
let failed = 0;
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
async function place(selector) {
  await waitFor(() => hostEval(`document.querySelector(${JSON.stringify(selector)})?.getClientRects().length > 0`), selector);
  return hostEval(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
}
const mouse = (type, p) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
async function click(selector) {
  const p = await place(selector);
  await mouse('mousePressed', p);
  await mouse('mouseReleased', p);
}
async function press(key, code = 0, text) {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code, ...(text ? { text } : {}) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code });
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `receiver-${name}.png`), Buffer.from(r.data, 'base64'));
}
async function step(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`통과  ${name}`);
  } catch (e) {
    exitCode = 1;
    failed += 1;
    console.log(`실패  ${name}: ${e.message}`);
    await shot(`실패-${failed}`).catch(() => {});
  }
}

const text = (selector) => hostEval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e && e.getClientRects().length ? e.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`);
const button = () => text('#receiverOpen');
const title = () => hostEval(`document.getElementById('receiverOpen').title`);
const warned = () => hostEval(`document.getElementById('receiverOpen').classList.contains('warn')`);
const eye = () => hostEval(`(() => { const e = document.getElementById('watchState'); return { state: e.hidden ? 'hidden' : e.dataset.watch, text: e.title }; })()`);
const row = (name) => hostEval(`[...document.querySelectorAll('#receiverMenu [role="radio"]')].find((r) => r.querySelector('.who').textContent.includes(${JSON.stringify(name)}))?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`);
const checked = () => hostEval(`document.querySelector('#receiverMenu [aria-checked="true"] .who')?.textContent ?? null`);
const focused = () => hostEval(`document.activeElement.querySelector?.('.who')?.textContent ?? document.activeElement.id`);
/** 그 이름의 줄을 가리키는 선택자. 번호는 화면에 없으므로 화면이 받은 열쇠로 찾는다. */
const rowOf = async (name) => `#receiverMenu [data-receiver="${await hostEval(`[...document.querySelectorAll('#receiverMenu [role="radio"]')].find((r) => r.querySelector('.who').textContent.includes(${JSON.stringify(name)})).dataset.receiver`)}"]`;
const fits = () => hostEval(`document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('header *')].every((e) => { const r = e.getBoundingClientRect(); return !r.width || (r.left >= -1 && r.right <= innerWidth + 1); })`);

const uuid = (n) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const chats = [];

try {
  await waitFor(() => fs.existsSync(path.join(data, 'keys.json')) && coreOut.includes('Press Ctrl+C to stop.'), '코어', 60000);
  const keys = JSON.parse(fs.readFileSync(path.join(data, 'keys.json'), 'utf8'));
  const api = async (p, body) => {
    const res = await fetch(`${U}${p}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${keys.human}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return res.json();
  };
  /** AI 대화 하나의 흉내. aic bridge 처럼 번호를 머리글로 싣는다. watch 는 그 bridge 의 알림 연결이고, close 는 대화창을 닫은 것이다. */
  const chat = async (n) => {
    const headers = { authorization: `Bearer ${keys.ai}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-aic-chat': uuid(n), 'x-aic-wake': 'inbox' };
    let rpcId = 0;
    const stop = new AbortController();
    const rpc = (method, params, note = false) => fetch(`${U}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', ...(note ? {} : { id: ++rpcId }), method, params }) });
    const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.1.400' } });
    headers['mcp-session-id'] = init.headers.get('mcp-session-id');
    await init.text();
    await (await rpc('notifications/initialized', {}, true)).text();
    const c = {
      call: async (tool, args) => {
        const raw = await (await rpc('tools/call', { name: tool, arguments: args })).text();
        const j = JSON.parse(raw.startsWith('{') ? raw : /^data: (.*)$/m.exec(raw)[1]);
        if (j.error) throw new Error(JSON.stringify(j.error));
        const out = j.result.content.map((x) => x.text ?? '').join('\n');
        return out.startsWith('{') ? JSON.parse(out) : { text: out };
      },
      // 답을 쥐고 있어야 메모리를 정리할 때 연결이 닫히지 않는다
      watch: async (doc) => {
        c.stream = await fetch(`${U}/api/documents/${doc}/events?chat=${uuid(n)}&wake=inbox`, { headers: { authorization: `Bearer ${keys.ai}` }, signal: stop.signal });
        assert.equal(c.stream.ok, true);
      },
      close: async () => {
        stop.abort();
        await fetch(`${U}/mcp`, { method: 'DELETE', headers }).catch(() => undefined);
      },
    };
    chats.push(c);
    return c;
  };

  const docs = await chat(1);
  const opened = await docs.call('create_document', { title: '회원 안내', plugin: 'aic.html-design' });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const chosen = await api(`/api/starts/${encodeURIComponent(opened.start)}/choose`, { title: opened.title });
  assert.equal(chosen.ok, true, JSON.stringify(chosen));
  const doc = chosen.start.document;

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
  const size = (width, height, mobile = false) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await size(1300, 900);
  const show = async () => {
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${U}/#key=${keys.human}` });
    await waitFor(() => hostEval(`document.getElementById('workTitle')?.textContent === '회원 안내' && renderedRevs.size > 0 && drawnRev !== null`), '작업이 열리고 그려짐', 20000);
  };
  await show();
  /** 플러그인 화면이 부르는 것과 같은 부름으로 선택을 보낸다. 답은 그 화면이 받는 것이다. */
  const select = async () => {
    const out = await hostEval(`METHODS.shareSelection({ base: drawnRev, role: 'reference', said: '여기', payload: { format: 'test/1' }, records: [] })`);
    assert.equal(out.ok, true, JSON.stringify(out));
    return out;
  };
  const status = () => text('#status');

  // 이 작업을 연 AI 대화가 하나도 없는 작업. 사람이 화면에서 만든 것과 같다
  const alone = (await api('/api/documents', { title: '가을 전시', plugin: 'aic.html-design' })).documentId;
  const go = async (to, name) => {
    await hostEval(`openDocument(${JSON.stringify(to)})`);
    await waitFor(() => hostEval(`document.getElementById('workTitle').textContent === ${JSON.stringify(name)} && renderedRevs.size > 0 && drawnRev !== null && receiverNow !== null && activityState?.doc === documentId`), name, 20000);
  };
  const box = () => hostEval(`(() => { const r = document.getElementById('receiverOpen').getBoundingClientRect(); return [r.left, r.width]; })()`);
  const band = () => hostEval(`document.getElementById('updateLine').textContent`);
  const NOBODY = '지금 받을 AI 대화가 없습니다. 대화창에서 AI 에게 이 작업을 열어 달라고 하세요 방법 보기';
  let still;
  await step('받을 대화가 없으면 "받는 대화: 없음" 이다. 여느 때의 색이고, 눈과 위쪽 소식 줄의 경고는 없다', async () => {
    await go(alone, '가을 전시');
    await waitFor(async () => (await button()) === '받는 대화: 없음', '버튼');
    assert.equal(await warned(), false);
    assert.equal((await eye()).state, 'hidden');
    assert.match(await title(), /지금 이 작업을 연 AI 대화가 없습니다/);
    assert.doesNotMatch(await band(), /알림|watch/);
    still = await box();
    await shot('00-없음');
  });

  await step('누르면 목록이 AI 를 부르는 방법을 알린다. 대화창에 할 말을 복사한다. Esc 는 닫는다', async () => {
    await click('#receiverOpen');
    assert.equal(await focused(), '자동');
    assert.match(await row('자동'), /지금 이 작업을 연 AI 대화가 없습니다\./);
    assert.equal(await hostEval(`document.querySelector('[data-receiver-line]').value`), '"가을 전시" AIC 작업을 열어 줘');
    assert.doesNotMatch(await text('#receiverMenu'), /aic watch|바로 받을 대화가 없습니다/);
    await shot('00-없음-목록');
    await send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'], origin: U });
    await click('#receiverMenu [data-guide-copy]');
    await waitFor(async () => (await text('#receiverMenu .guide-done')) === '복사했습니다.', '복사');
    await hostEval('renderReceiver()');
    assert.equal(await text('#receiverMenu .guide-done'), '복사했습니다.', '같은 상태면 다시 그리지 않는다');
    // 안내가 그대로인데 목록의 다른 글이 바뀌어도 초점과 복사했다는 글이 남는다
    await hostEval(`document.querySelector('#receiverMenu [data-guide-copy]').focus(); window.__ai = activityState; activityState = { ...activityState, ai: activityState.ai.map((a) => ({ ...a, watchingOther: { id: 'x', title: '여름 행사' } })) }; renderReceiver()`);
    assert.match(await row('자동'), /여름 행사/);
    assert.equal(await text('#receiverMenu .guide-done'), '복사했습니다.');
    assert.equal(await hostEval(`document.activeElement.hasAttribute('data-guide-copy')`), true, '초점');
    await hostEval('activityState = window.__ai; renderReceiver()');
    await press('Escape', 27);
    assert.equal(await text('#receiverMenu'), '');
    assert.equal(await focused(), 'receiverOpen');
    await size(380, 812, true);
    await sleep(250);
    assert.equal(await button(), '받는 대화: 없음');
    assert.equal(await fits(), true);
    await shot('00-없음-380');
    await click('#receiverOpen');
    assert.equal(await fits(), true);
    await shot('00-없음-목록-380');
    await press('Escape', 27);
    await size(1300, 900);
  });

  await step('받을 대화가 없는데 보내면 그때 알린다: 선택, 질문, 옮기기 제안. 안내의 버튼은 목록을 연다', async () => {
    await select();
    assert.equal(await status(), `선택을 저장했습니다. ${NOBODY}`);
    await shot('00-없음-보낸-뒤');
    await click('[data-receiver-open]');
    assert.match(await text('#receiverMenu'), /이렇게 말하세요/);
    await press('Escape', 27);
    await click('#sideQuestion');
    await click('#askText');
    await send('Input.insertText', { text: '언제 끝나나요?' });
    await click('#askSend');
    await waitFor(async () => /질문을 저장했습니다\. 지금 받을 AI 대화가 없습니다/.test(await text('#questionPane')), '질문');
    await click('#sideQuestion');
    // AI 의 답을 기다리는 옮기기 제안은 AI 가 반대했을 때만 생긴다. 코어의 답을 흉내 낸다
    await hostEval(`(async () => { const real = api; api = async (p, o) => (/\\/switch$/.test(p) ? { ok: true, switched: false, proposal: { id: 'w9' }, outcome: { kind: 'waiting_ai', unseen: [] } } : real(p, o)); try { await sendSwitch({ to: 'p1' }); } finally { api = real; } })()`);
    assert.equal(await status(), `옮기기 제안 w9 은 AI 의 확인을 기다립니다. ${NOBODY}`);
    await hostEval(`setStatus('')`);
  });

  await step('목록에 없는 AI 가 지켜보면 "없음" 이라고 하지 않고, 버튼은 움직이지 않는다', async () => {
    const stop = new AbortController();
    const stream = await fetch(`${U}/api/documents/${alone}/events`, { headers: { authorization: `Bearer ${keys.ai}` }, signal: stop.signal });
    assert.equal(stream.ok, true);
    await waitFor(async () => (await button()) === '받는 대화: 목록에 없는 AI', '버튼');
    assert.deepEqual(await box(), still);
    await select();
    assert.equal(await status(), '목록에 없는 AI 가 받습니다');
    stop.abort();
    await waitFor(async () => (await button()) === '받는 대화: 없음', '끝남', 20000);
    await go(doc, '회원 안내');
  });

  await step('다른 컴퓨터의 AI: 일하는 중이면 이 컴퓨터의 AI 를 부르는 방법을 보이고, 지켜보면 선택을 받고 질문은 받지 않는다', async () => {
    // 끝난 뒤에도 2분 동안 일하는 중으로 보여, 다른 단계가 쓰지 않는 작업에서 본다
    const winter = (await api('/api/documents', { title: '겨울 전시', plugin: 'aic.html-design' })).documentId;
    await go(winter, '겨울 전시');
    const far = await api('/api/participants', { kind: 'ai', name: '민수 AI' });
    assert.equal((await api(`/api/documents/${winter}/participants`, { participant: far.participant.id, allowed: true })).ok, true);
    const stop = new AbortController();
    const stream = await fetch(`${U}/api/documents/${winter}/events`, { headers: { authorization: `Bearer ${far.key}` }, signal: stop.signal });
    assert.equal(stream.ok, true);
    await waitFor(async () => (await button()) === '받는 대화: 민수 AI', '지켜봄');
    await select();
    assert.equal(await status(), '민수 AI 가 받습니다');
    await click('#sideQuestion');
    await click('#askText');
    await send('Input.insertText', { text: '몇 시인가요?' });
    await click('#askSend');
    await waitFor(async () => /다른 컴퓨터의 AI 는 질문을 받지 않습니다/.test(await text('#questionPane')), '질문');
    await click('#sideQuestion');
    stop.abort();
    await waitFor(async () => (await button()) === '받는 대화: AI 가 일하는 중', '일하는 중', 20000);
    await select();
    assert.match(await status(), /다른 컴퓨터의 AI 가 일하는 중이라 지금 바로 받지 못합니다.* 방법 보기$/);
    await click('[data-receiver-open]');
    assert.equal(await hostEval(`document.querySelector('[data-receiver-line]').value`), '"겨울 전시" AIC 작업을 열어 줘');
    await shot('00-먼-AI-일하는-중');
    await press('Escape', 27);
    await size(380, 812, true);
    await sleep(250);
    assert.equal(await hostEval(`(() => { const n = document.querySelector('#receiverOpen .name'); return n.scrollWidth <= n.clientWidth; })()`), true, '줄지 않는다');
    await size(1300, 900);
    await go(doc, '회원 안내');
  });

  await step('이름 없는 대화 하나: 앱 이름과 (자동) 이 보인다', async () => {
    await docs.watch(doc);
    await docs.call('read_memos', { document: doc });
    await waitFor(async () => (await button()) === '받는 대화: Claude Code (자동)', '버튼');
    assert.equal(await warned(), false);
    assert.equal(await hostEval(`document.getElementById('receiverOpen').getAttribute('aria-label') === document.getElementById('receiverOpen').title`), true);
  });

  await step('AI 가 다른 작업에 있으면 어느 작업인지 title 과 목록에 적는다', async () => {
    const at = await box();
    await go(alone, '가을 전시');
    await waitFor(async () => /AI 는 지금 다른 작업\(회원 안내\)에 있습니다/.test(await title()), 'title');
    assert.equal(await button(), '받는 대화: 없음');
    assert.equal(await warned(), false);
    assert.equal((await box())[1], at[1], '너비가 같다');
    await click('#receiverOpen');
    assert.match(await row('자동'), /AI 는 지금 다른 작업\(회원 안내\)에 있습니다/);
    await shot('00-다른-작업');
    await size(380, 812, true);
    await sleep(250);
    assert.equal(await fits(), true);
    await shot('00-다른-작업-380');
    await press('Escape', 27);
    await size(1300, 900);
    await go(doc, '회원 안내');
  });

  let review;
  await step('이름을 적은 대화 둘: 자동은 가장 나중에 쓴 대화이고, 새로 고치지 않아도 바뀐다. 이름은 글자로만 들어간다', async () => {
    assert.equal((await docs.call('join_work', { document: doc, name: '<b>문서</b> 정리' })).ok, true);
    await waitFor(async () => (await button()) === '받는 대화: <b>문서</b> 정리 (자동)', '이름');
    assert.equal(await hostEval(`document.querySelector('#receiverOpen b')`), null);
    review = await chat(2);
    assert.equal((await review.call('join_work', { document: doc, name: '검토' })).ok, true);
    await review.watch(doc);
    await waitFor(async () => (await button()) === '받는 대화: 검토 (자동)', '나중에 쓴 대화');
    await shot('01-자동');
  });

  await step('목록: 위쪽 줄 바로 아래에 열리고 [자동] 에 초점이 있다. 대화마다 이름, 앱, 상태, 쓴 때가 보인다', async () => {
    await click('#receiverOpen');
    assert.equal(await hostEval(`document.querySelector('#receiverMenu [role="radiogroup"]').getAttribute('aria-label')`), '받는 대화 고르기');
    assert.equal(await hostEval(`document.getElementById('receiverOpen').getAttribute('aria-expanded')`), 'true');
    assert.equal(await focused(), '자동');
    assert.equal(await checked(), '자동');
    assert.match(await row('자동'), /지금은 검토\(Claude Code\) 가 받습니다\. 이 작업을 가장 최근에 쓴 대화라서입니다\./);
    assert.match(await row('문서'), /^<b>문서<\/b> 정리\(Claude Code\) 바로 받음 마지막으로 쓴 때: /);
    assert.equal(await fits(), true);
    await shot('02-목록');
  });

  await step('화살표는 초점만 옮긴다. 열린 동안 알림이 와도 초점과 줄의 순서가 그대로다', async () => {
    await press('ArrowDown', 40);
    await press('ArrowDown', 40);
    const at = await focused();
    assert.match(at, /문서/);
    const before = await hostEval(`[...document.querySelectorAll('#receiverMenu .who')].map((e) => e.textContent)`);
    await docs.call('read_memos', { document: doc });
    await waitFor(async () => /지금은 <b>문서/.test(await row('자동')), '자동이 바뀜');
    assert.equal(await focused(), at);
    assert.deepEqual(await hostEval(`[...document.querySelectorAll('#receiverMenu .who')].map((e) => e.textContent)`), before);
    assert.equal(await checked(), '자동', '화살표로는 고르지 않는다');
  });

  await step('줄을 누르는 중에 알림이 와도 누른 대화가 골라진다', async () => {
    const p = await place(await rowOf('문서'));
    await hostEval(`window.__row = document.querySelector(${JSON.stringify(await rowOf('문서'))})`);
    await mouse('mousePressed', p);
    await review.call('read_memos', { document: doc });
    await sleep(600);
    assert.equal(await hostEval('window.__row.isConnected'), true, '누르는 줄을 다시 그리지 않는다');
    await mouse('mouseReleased', p);
    await waitFor(async () => (await button()) === '받는 대화: <b>문서</b> 정리', '고름');
    assert.equal(await text('#receiverMenu'), '', '고르면 닫힌다');
    assert.equal(await focused(), 'receiverOpen');
    // 다른 대화가 더 나중에 써도 고른 것은 그대로다
    await review.call('read_memos', { document: doc });
    await sleep(500);
    assert.equal(await button(), '받는 대화: <b>문서</b> 정리');
  });

  await step('Esc 와 목록 밖을 누르면 닫힌다', async () => {
    await click('#receiverOpen');
    assert.match(await focused(), /문서/, '고른 줄에 초점이 있다');
    await press('Escape', 27);
    assert.equal(await text('#receiverMenu'), '');
    assert.equal(await focused(), 'receiverOpen');
    await click('#receiverOpen');
    await mouse('mousePressed', { x: 200, y: 890 });
    await mouse('mouseReleased', { x: 200, y: 890 });
    await waitFor(async () => (await text('#receiverMenu')) === '', '닫힘');
  });

  await step('선택을 보내면 받는 대화를 알린다. 플러그인 화면에는 대화의 이름을 넘기지 않는다', async () => {
    const out = await select();
    assert.equal('receiver' in out, false);
    assert.equal(await status(), '<b>문서</b> 정리(Claude Code) 가 받습니다');
    assert.equal((await eye()).state, 'hidden');
    await shot('03-보낸-뒤');
  });

  await step('고른 대화가 닫히면 경고색이고 다른 대화로 넘기지 않는다. 눈은 없다', async () => {
    await docs.close();
    await waitFor(async () => (await button()) === '고른 대화를 깨울 수 없습니다', '경고', 25000);
    assert.equal(await warned(), true);
    assert.match(await title(), /^받는 대화: <b>문서<\/b> 정리\(Claude Code\)\. 고른 대화를 깨울 수 없습니다\./);
    assert.equal((await eye()).state, 'hidden');
    await select();
    assert.match(await status(), /^선택은 저장했지만 고른 대화를 깨울 수 없습니다\. 받는 대화를 바꾸세요 받는 대화 고르기$/);
    await shot('04-고른-대화가-닫힘');
    await size(380, 812, true);
    await sleep(250);
    assert.equal(await fits(), true);
    await shot('04-고른-대화가-닫힘-380');
    await size(1300, 900);
  });

  await step('안내의 버튼으로 목록을 열어 자동으로 되돌린다. 보낸 선택이 넘어간 것도 알린다', async () => {
    await click('[data-receiver-open]');
    assert.match(await row('문서'), /닫힘.*다른 대화나 \[자동\] 을 고르세요/);
    await click('#receiverMenu [data-receiver=""]');
    await waitFor(async () => (await button()) === '받는 대화: 검토 (자동)', '자동');
    assert.equal(await warned(), false);
    await waitFor(async () => /^검토\(Claude Code\) 가 받습니다/.test(await status()), '넘어간 것을 알림');
    assert.equal((await eye()).state, 'hidden');
    await click('#receiverOpen');
    assert.equal(await row('문서'), '', '고르지 않은 닫힌 대화는 보이지 않는다');
    await press('Escape', 27);
  });

  await step('같은 앱의 이름 없는 대화가 둘이면 번호를 붙인다', async () => {
    // 읽지 않은 선택이 있는 동안은 그것을 받을 대화가 그대로 보인다. 읽고 나면 가장 나중에 쓴 대화다
    await review.call('read_selection', { document: doc });
    for (const n of [3, 4]) {
      const c = await chat(n);
      await c.call('read_memos', { document: doc });
      await c.watch(doc);
    }
    await waitFor(async () => /^받는 대화: Claude Code \d \(자동\)$/.test(await button()), '번호');
    await click('#receiverOpen');
    await waitFor(() => hostEval(`[...document.querySelectorAll('#receiverMenu .who')].filter((e) => /^Claude Code \\d$/.test(e.textContent)).length === 2`), '두 줄');
    await press('Escape', 27);
  });

  await step('좁은 창과 어두운 화면: 버튼과 목록이 창 밖으로 넘치지 않는다', async () => {
    assert.equal((await chats.at(-1).call('join_work', { document: doc, name: '아주 긴 이름을 적은 대화창 하나의 이름입니다 끝' })).ok, true);
    await waitFor(async () => (await button()).includes('아주 긴 이름'), '긴 이름');
    assert.equal(await fits(), true);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    for (const width of [768, 375, 320]) {
      await size(width, 812, true);
      await sleep(250);
      assert.equal(await fits(), true, `${width}px`);
      assert.ok(await hostEval(`document.getElementById('receiverOpen').getBoundingClientRect().width <= 150`), `${width}px 버튼 너비`);
      await click('#receiverOpen');
      assert.equal(await fits(), true, `${width}px 목록`);
      await shot(`05-좁은-창-${width}`);
      await press('Escape', 27);
    }
    // 자동인데 받을 대화가 없을 때. 코어를 켠 뒤 30초를 기다려야 생기는 상태라 답을 흉내 낸다
    await hostEval(`window.__refresh = [refreshActivity, refreshReceiver]; refreshActivity = refreshReceiver = async () => {}; activityState = { ...activityState, ai: [] }; takeReceiver({ ...receiverNow, chosen: null, receiver: null, why: null, passed: null, chats: receiverNow.chats.map((c) => ({ ...c, reach: 'unreachable' })) })`);
    assert.equal(await button(), '깨울 수 없음', '좁은 창에서도 뜻이 통한다');
    assert.equal(await warned(), true);
    assert.equal(await hostEval(`(() => { const n = document.querySelector('#receiverOpen .name'); return n.scrollWidth <= n.clientWidth; })()`), true, '줄지 않는다');
    await click('#receiverOpen');
    assert.match(await row('검토'), /aic watch 를 켜 줘/, 'Claude Code 의 할 일');
    assert.equal(await fits(), true);
    await shot('05-깨울-수-없음');
    await press('Escape', 27);
    await hostEval('[refreshActivity, refreshReceiver] = window.__refresh; refreshActivity(); refreshReceiver(true)');
    await size(1300, 900);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  });

  await step('토론 확인 창: 붙여 넣은 줄 없이 이름만 대고 들어온 역할에 "AI 가 스스로 들어옴" 이 보인다', async () => {
    const turn = async (who, seq, t, steps = []) => {
      const r = await who.call('apply_operation', { document: doc, request_id: `turn-${seq}`, base_revision: (await api(`/api/documents/${doc}/instances`)).latest, steps, turn: t });
      assert.equal(r.ok, true, JSON.stringify(r));
    };
    await turn(review, 1, { do: 'ask', topic: '첫 화면의 순서', after: 'new', words: ['처음 말씀'], members: ['반대 의견', '보안'], rounds: 1 }, [{ op: 'core.memo.add', input: { type: 'memo', text: '사진을 먼저 두는 안' } }]);
    await waitFor(() => text('#turnDialog'), '확인 창');
    await turn(chats.at(-1), 2, { do: 'join', as: '반대 의견' });
    await waitFor(async () => (await text('[data-turn-row="반대 의견"]')).includes('AI 가 스스로 들어옴'), '스스로 들어옴');
    assert.doesNotMatch(await text('[data-turn-row="보안"]'), /스스로 들어옴/);
    await shot('06-토론');
    await click('[data-turn="decline"]');
    await waitFor(async () => (await text('#turnDialog')) === '', '창이 닫힘');
  });

  await step('영어 화면: 버튼, 목록, 보낸 뒤의 글에 한국어가 없다(AI 가 적은 이름은 빼고)', async () => {
    assert.equal((await chats.at(-1).call('join_work', { document: doc, name: 'Writer' })).ok, true);
    assert.equal((await review.call('join_work', { document: doc, name: 'Review' })).ok, true);
    await chats.at(-1).call('read_memos', { document: doc });
    await api('/api/settings/language', { language: 'en' });
    await show();
    await waitFor(async () => (await button()) === 'Goes to: Writer (auto)', '버튼');
    await click('#receiverOpen');
    assert.doesNotMatch(await hostEval(`document.getElementById('receiverMenu').outerHTML`), /[ㄱ-ㆎ가-힣]/);
    assert.match(await row('Automatic'), /Now it goes to Writer \(Claude Code\)\./);
    await shot('07-영어');
    await press('Escape', 27);
    await select();
    assert.equal(await status(), 'Writer (Claude Code) gets it');
    assert.doesNotMatch(await title(), /[ㄱ-ㆎ가-힣]/);
    await go(alone, '가을 전시');
    await waitFor(async () => (await button()) === 'Goes to: no one', '없음');
    await click('#receiverOpen');
    assert.doesNotMatch((await text('#receiverMenu')).replace(/회원 안내|가을 전시/g, ''), /[ㄱ-ㆎ가-힣]/);
    assert.equal(await hostEval(`document.querySelector('[data-receiver-line]').value`), 'Open the AIC work "가을 전시"');
    await shot('07-영어-없음');
    await press('Escape', 27);
    await size(320, 812, true);
    await sleep(250);
    assert.equal(await hostEval(`(() => { const n = document.querySelector('#receiverOpen .name'); return n.scrollWidth <= n.clientWidth; })()`), true, '줄지 않는다');
    assert.equal(await fits(), true);
    // 상태를 적은 영어 버튼도 줄지 않는다. 답은 흉내 낸다
    await hostEval(`window.__refresh = [refreshActivity, refreshReceiver]; refreshActivity = refreshReceiver = async () => {}; window.__was = [activityState, receiverNow]`);
    const one = { id: 'k', name: null, app: 'Claude Code', number: null, lastAt: null, discussion: null };
    const states = [['no one (asleep)', [{ ...one, reach: 'unreachable' }], []], ['no one (connecting)', [{ ...one, reach: 'connecting' }], []], ['no one (AI is busy)', [], [{ participant: 'ai-9', name: 'Min', watching: false, watchEndedAt: new Date().toISOString(), lastCall: null }]]];
    for (const [name, chatsNow, ai] of states) {
      for (const width of [320, 1300]) {
        await size(width, 812);
        await hostEval(`activityState = { doc: documentId, ai: ${JSON.stringify(ai)} }; takeReceiver({ chosen: null, receiver: null, why: null, passed: null, chats: ${JSON.stringify(chatsNow)} })`);
        await sleep(150);
        assert.equal(await button(), width === 320 ? name : `Goes to: ${name}`);
        assert.equal(await hostEval(`(() => { const n = document.querySelector('#receiverOpen .name'); return n.scrollWidth <= n.clientWidth; })()`), true, `${name} ${width}px`);
      }
    }
    await hostEval('[refreshActivity, refreshReceiver] = window.__refresh; [activityState, receiverNow] = window.__was; renderReceiver()');
    await size(1300, 900);
    await go(doc, '회원 안내');
    await api('/api/settings/language', { language: 'ko' });
  });

  await step('원격 사람의 화면에는 버튼이 없고 눈이 그대로 있다. 위쪽 소식 줄의 경고는 없다', async () => {
    const phone = await api('/api/participants', { kind: 'human', name: '휴대폰' });
    for (const d of [doc, alone]) assert.equal((await api(`/api/documents/${d}/participants`, { participant: phone.participant.id, allowed: true })).ok, true);
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${U}/#key=${phone.key}` });
    await waitFor(() => hostEval(`typeof renderedRevs !== 'undefined' && renderedRevs.size > 0 && drawnRev !== null`), '작업이 그려짐', 20000);
    await hostEval(`openDocument(${JSON.stringify(doc)})`);
    await waitFor(async () => (await eye()).state === 'on', '눈');
    assert.equal(await button(), '');
    await shot('08-원격');
    await size(380, 812, true);
    await sleep(250);
    assert.equal(await fits(), true);
    await shot('08-원격-380');
    await size(1300, 900);
    await hostEval(`openDocument(${JSON.stringify(alone)})`);
    await waitFor(async () => ['off', 'busy'].includes((await eye()).state), '꺼진 눈');
    assert.equal(await button(), '');
    assert.doesNotMatch(await band(), /알림|watch/);
    await shot('08-원격-꺼짐');
  });

  await step('처음 화면(작업 목록)에서는 숨는다', async () => {
    await hostEval('showHome()');
    assert.equal(await button(), '');
  });

  await step('화면에 스크립트 오류가 없다', async () => {
    assert.deepEqual(problems, []);
  });
} catch (e) {
  exitCode = 1;
  console.log(`중단: ${e.stack ?? e.message}`);
} finally {
  console.log(`\n${passed} 통과, ${failed} 실패. 화면 사진: ${shots}`);
  for (const c of chats) await c.close();
  await finish();
}
