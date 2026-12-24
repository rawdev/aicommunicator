// 질문 탭(questions.md 7절)을 실제 코어와 브라우저로 본다. npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/questions.check.mjs
// 임시 데이터 폴더와 포트 0 으로 코어를 이 프로세스에 켠다. AI 대화는 흉내(MCP 연결)이고, 깨울 수 있는 상태는 aic watch 가 여는 알림 연결
// (events?chat=)로 만든다. 실제 Claude 와 Codex 는 부르지 않는다. 사람이 하는 일(답하기, [가정대로], 묻기)은 화면을 눌러 하고, 한글 조합은 브라우저의
// 입력기 흉내로 한다. 원격 사람(휴대폰)의 화면도 연다. Edge 나 Chrome 이 필요하다. 다른 곳에 있으면 AIC_BROWSER 에 경로를 적는다. 화면 사진은
// AIC_SHOTS 폴더에 남긴다.
import '../test-env.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newAiConnection } from '../../packages/core/src/host/start-guide.ts';
import { startCore } from '../../packages/core/src/start.ts';

process.env.AIC_NO_BROWSER = '1';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-questions-check-'));
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(shots, { recursive: true });
const connection = newAiConnection();
const core = await startCore({
  port: 0,
  data: path.join(tmp, 'data'),
  language: 'ko',
  pluginDirs: [path.join(root, 'packages')],
  watchCommand: 'aic-test watch',
  aiConnection: connection,
  openScreen: () => true,
  codexWatch: (thread) => {
    if (!connection.codexWatches?.some((w) => w.thread === thread)) connection.codexWatches = [...(connection.codexWatches ?? []), { thread, status: 'ready', note: '' }];
    return { started: true, already: false, ready: true };
  },
  log: () => {},
  error: () => {},
});
const profile = path.join(tmp, 'profile');
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-features=BackForwardCache', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--window-size=1300,900', 'about:blank'], { stdio: 'ignore' });

let exitCode = 0;
let passed = 0;
let ws = null;
let id = 0;
const waiting = new Map();
const problems = [];
const watches = [];
let lost = 0; // 응답을 버릴 POST /questions 의 수
let frame = null; // 플러그인 화면(따로 도는 sandbox iframe)의 세션

function send(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const i = ++id;
    waiting.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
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
    await sleep(60);
  }
  throw new Error(`기다리다 끝남: ${what}${last ? ` (${last.message})` : ''}`);
}
async function hostEval(expression, session) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function place(selector) {
  await waitFor(() => hostEval(`document.querySelector(${JSON.stringify(selector)})?.getClientRects().length > 0`), selector);
  await hostEval(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'nearest' })`);
  return hostEval(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
}
const mouse = (type, p) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
async function click(selector) {
  const p = await place(selector);
  await mouse('mousePressed', p);
  await mouse('mouseReleased', p);
}
const text = (selector) => hostEval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e && e.getClientRects().length ? e.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`);
const fits = () => hostEval(`document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#side:not([hidden]) *, header *, #turnBand *')].every((e) => { const r = e.getBoundingClientRect(); return !r.width || r.right <= innerWidth + 1; })`);
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `questions-${name}.png`), Buffer.from(r.data, 'base64'));
}
const WIDE = { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false };
const NARROW = { width: 375, height: 812, deviceScaleFactor: 2, mobile: true };
const size = (s) => send('Emulation.setDeviceMetricsOverride', s);
const scheme = (value) => send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
async function step(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`통과  ${name}`);
  } catch (e) {
    exitCode = 1;
    console.log(`실패  ${name}: ${e.message}`);
    await shot(`실패-${name.slice(0, 5)}`).catch(() => {});
  }
}

const http = async (p, body, key = core.keys.human) => {
  const res = await fetch(core.url + p, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return res.json();
};
const uuid = (n) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
/** AI 대화 하나의 흉내. 대화의 번호는 머리글로 싣는다. */
async function chat(name, extra) {
  const headers = { authorization: `Bearer ${core.keys.ai}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...extra };
  let n = 0;
  const rpc = (method, params, note = false) => fetch(`${core.url}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', ...(note ? {} : { id: ++n }), method, params }) });
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '1' } });
  headers['mcp-session-id'] = init.headers.get('mcp-session-id');
  await init.text();
  await (await rpc('notifications/initialized', {}, true)).text();
  return async (tool, args) => {
    const raw = await (await rpc('tools/call', { name: tool, arguments: args })).text();
    const j = JSON.parse(raw.startsWith('{') ? raw : /^data: (.*)$/m.exec(raw)[1]);
    const out = j.result.content.map((c) => c.text ?? '').join('\n');
    return out.startsWith('{') ? JSON.parse(out) : out;
  };
}
/** 그 대화의 aic watch 처럼 알림을 듣는다. 이것이 열려 있는 동안 코어는 그 대화를 깨울 수 있는 것으로 본다. 답을 쥐고 있어야 연결이 닫히지 않는다. */
async function watch(doc, n) {
  const stop = new AbortController();
  const res = await fetch(`${core.url}/api/documents/${doc}/events?chat=${uuid(n)}`, { headers: { authorization: `Bearer ${core.keys.ai}` }, signal: stop.signal });
  watches.push({ stop, res });
}
let seq = 0;
const base = async (doc) => (await http(`/api/documents/${doc}/instances`)).latest;
const ops = async (who, doc, steps, extra = {}) => {
  const r = await who('apply_operation', { document: doc, request_id: `c-${(seq += 1)}`, base_revision: await base(doc), steps, ...extra });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
};
/** 질문이나 답은 커서와 상관없이 따로 보낸다. */
const ask = (who, doc, input, op = 'add') => ops(who, doc, [{ op: `core.question.${op}`, input }]);
const read = async (doc) => (await http(`/api/documents/${doc}/questions`)).questions;
const question = async (doc, id) => (await read(doc)).find((q) => q.id === id);
const card = (id) => `[data-question="${id}"]`;
const field = (id) => `[data-question-text="${id}"]`;
const value = (selector) => hostEval(`document.querySelector(${JSON.stringify(selector)})?.value`);
const cards = () => hostEval(`[...document.querySelectorAll('#questions > .question')].map((e) => e.dataset.question)`);
const button = () => hostEval(`(() => { const b = document.getElementById('sideQuestion'); return { hidden: b.hidden, waiting: b.hasAttribute('data-waiting'), text: b.innerText.trim(), name: b.getAttribute('aria-label') }; })()`);
const status = () => text('#questionSaid');
const inFrame = (expression) => hostEval(expression, frame);
async function type(selector, words) {
  await click(selector);
  await send('Input.insertText', { text: words });
}

try {
  const port = await waitFor(() => fs.existsSync(path.join(profile, 'DevToolsActivePort')) && fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0], '브라우저', 15000);
  const tab = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page'), '탭');
  ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    }
    if (m.method === 'Target.attachedToTarget' && m.params.targetInfo.type === 'iframe') {
      frame = m.params.sessionId;
      send('Runtime.enable', {}, frame).catch(() => {});
    }
    if (m.method === 'Fetch.requestPaused') {
      const drop = lost > 0 && m.params.request.method === 'POST';
      if (drop) lost -= 1;
      send(drop ? 'Fetch.failRequest' : 'Fetch.continueRequest', { requestId: m.params.requestId, ...(drop ? { errorReason: 'ConnectionReset' } : {}) }).catch(() => {});
    }
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  };
  await send('Runtime.enable');
  await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
  await send('Page.enable');
  await size(WIDE);
  await scheme('light');

  const ai = await chat('claude-code', { 'x-aic-chat': uuid(1) });
  const created = await ai('create_document', { title: '회원 가입', plugin: 'aic.story' });
  const doc = (await http(`/api/starts/${encodeURIComponent(created.start)}/choose`, { title: created.title })).start.document;
  const show = async (key, language = 'ko') => {
    await http('/api/settings/language', { language });
    frame = null;
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${core.url}/#key=${key}` });
    await waitFor(() => hostEval(`document.getElementById('workTitle')?.textContent === '회원 가입' && !document.getElementById('view').hidden`), '작업이 열림', 20000);
    await waitFor(() => frame && inFrame(`document.querySelectorAll('button').length > 0`), '플러그인 화면');
    await sleep(700);
  };
  await show(core.keys.human);

  await step('질문이 없으면 [질문] 은 여느 아이콘과 같다. 탭에는 묻는 칸만 있다', async () => {
    assert.deepEqual(await button(), { hidden: false, waiting: false, text: '', name: '질문' });
    await click('#sideQuestion');
    assert.match(await text('#questionPane'), /^답할 질문이 없습니다$/);
    assert.equal(await hostEval(`document.getElementById('askText').getBoundingClientRect().height < 40`), true, '한 줄이다');
    await shot('01-없음');
    await click('#sideQuestion');
    assert.equal(await text('#questionPane'), '');
  });

  await step('AI 가 질문을 남기면 수만 보이고 아무것도 스스로 열리지 않는다. 플러그인 화면은 그대로다', async () => {
    await inFrame('window.__same = true');
    await ask(ai, doc, { text: '가입할 때 무엇을 받을까요?\n<b>이메일</b>은 비밀번호를 찾을 때 씁니다.', assumed: '이메일만 받는 것으로 쓴다', options: ['이메일만', '이메일과 휴대폰 번호', '소셜 로그인'] });
    await ask(ai, doc, { text: '만 14세 미만도 가입할 수 있나요?', assumed: '가입할 수 없는 것으로 쓰고, 보호자 동의 화면은 만들지 않는다' });
    await ask(ai, doc, { text: '탈퇴한 회원의 글을 어떻게 할까요?', assumed: '글은 남기고 이름만 "탈퇴한 회원" 으로 바꾼다' });
    await waitFor(async () => (await button()).text === '3', '수');
    assert.deepEqual(await button(), { hidden: false, waiting: true, text: '3', name: '질문, 답하지 않은 것 3개' });
    assert.equal(await text('#questionPane'), '');
    assert.equal(await inFrame('window.__same'), true);
    await shot('02-수');
  });

  await step('질문 탭: 물은 이, 글, "답이 없으면", 고를 것이 보이고 글은 글자로만 들어간다', async () => {
    await click('#sideQuestion');
    assert.deepEqual(await cards(), ['ask1', 'ask2', 'ask3']);
    const one = await text(card('ask1'));
    assert.match(one, /Claude Code/);
    assert.match(one, /<b>이메일<\/b>은/);
    assert.match(one, /답이 없으면: 이메일만 받는 것으로 쓴다/);
    assert.equal(await hostEval(`document.querySelector('[data-question-send="ask1"]').disabled`), true);
    await shot('03-질문');
    await scheme('dark');
    await shot('03-질문-어두운-화면');
    await size(NARROW);
    await sleep(300);
    // 좁은 창에서는 칸이 접힌다. 위쪽 줄의 버튼으로 다시 연다
    if (!(await text('#questionPane'))) await click('#sideQuestion');
    await sleep(200);
    assert.equal(await fits(), true, '좁은 창에서 옆으로 넘치지 않는다');
    await shot('03-질문-어두운-좁은-창');
    await scheme('light');
    await shot('03-질문-좁은-창');
    await size(WIDE);
    await sleep(300);
    if (!(await text('#questionPane'))) await click('#sideQuestion');
  });

  await step('고를 것을 누르면 답 칸에 들어가고 고쳐서 보낸다. watch 가 없으면 저장했다고만 한다', async () => {
    await click('[data-question-option="ask1 1"]');
    assert.equal(await value(field('ask1')), '이메일과 휴대폰 번호');
    await send('Input.insertText', { text: '. 휴대폰은 안 써도 된다' });
    await click('[data-question-send="ask1"]');
    await waitFor(async () => (await status()) === '답을 저장했습니다. 대화창에서 AI 에게 읽어 달라고 말하세요', '상태 줄');
    const q = await question(doc, 'ask1');
    assert.deepEqual([q.answers.length, q.answers[0].how, q.answers[0].text], [1, 'screen', '이메일과 휴대폰 번호. 휴대폰은 안 써도 된다']);
    await waitFor(async () => (await cards()).join() === 'ask2,ask3', '접힘');
    assert.equal((await button()).text, '2');
    await sleep(600);
    assert.match(await status(), /답을 저장했습니다/, '플러그인 화면이 다시 읽은 뒤에도 남는다');
    await shot('04-답한-뒤');
  });

  await step('답한 뒤에도 플러그인 화면은 잠기지 않고, 답하기 전에 쓰기 시작한 장면과 메모도 저장된다', async () => {
    assert.equal(await inFrame('window.__same'), true);
    const at = await hostEval(`(() => { const r = document.getElementById('view').getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
    const p = await inFrame(`(() => { const r = [...document.querySelectorAll('button')].find((b) => b.textContent === '+ 장면').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await mouse('mousePressed', { x: at.x + p.x, y: at.y + p.y });
    await mouse('mouseReleased', { x: at.x + p.x, y: at.y + p.y });
    await waitFor(() => inFrame(`!!document.querySelector('textarea[data-editor]')`), '장면 칸');
    await inFrame(`document.querySelector('textarea[data-editor]').focus()`);
    // 장면을 쓰는 사이에 질문에 답한다
    await http(`/api/documents/${doc}/questions`, { base: await base(doc), steps: [{ op: 'core.question.answer', input: { question: 'ask1', text: '휴대폰 번호는 빼도 된다' } }] });
    await sleep(500);
    await click('#view');
    await inFrame(`document.querySelector('textarea[data-editor]').focus()`);
    await send('Input.insertText', { text: '가입 첫 화면' });
    for (const t of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type: t, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(t === 'keyDown' ? { text: '\r' } : {}) });
    await waitFor(async () => JSON.stringify((await http(`/api/documents/${doc}/concept`)).body).includes('가입 첫 화면'), '장면이 저장됨');
    await http(`/api/documents/${doc}/cursor`, { action: 'done' });
    // 커서를 쥐었다는 줄이 사라져 화면이 밀린 뒤에 누른다
    await waitFor(async () => (await text('#cursorNote')) === '', '커서를 놓음');
    await sleep(500);
    await click('#tabMemo');
    await click('#newMemo');
    await waitFor(() => hostEval(`document.activeElement.closest('#memos') !== null`), '메모 칸');
    await send('Input.insertText', { text: '먼저 연 메모' });
    await http(`/api/documents/${doc}/questions`, { base: await base(doc), steps: [{ op: 'core.question.answer', input: { question: 'ask1', text: '휴대폰 번호도 받는다' } }] });
    await sleep(500);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 });
    await waitFor(async () => /먼저 연 메모/.test(JSON.stringify((await http(`/api/documents/${doc}/memos`)).memos)), '메모가 저장됨');
    await click('#tabQuestion');
  });

  await step('쓰는 동안 AI 가 작업을 고치고 질문을 더해도 한글 조합이 끊기지 않고 글이 남는다', async () => {
    await type(field('ask2'), '아니요, ');
    await hostEval(`window.__field = document.querySelector(${JSON.stringify(field('ask2'))})`);
    await send('Input.imeSetComposition', { text: '가', selectionStart: 1, selectionEnd: 1 });
    await ops(ai, doc, [{ op: 'row.add', input: { list: 'scene', lines: ['AI 의 장면'] } }], { done: true });
    await ask(ai, doc, { text: '비밀번호는 몇 자 이상인가요?', assumed: '10자 이상으로 쓴다' });
    await waitFor(async () => (await button()).text === '3', '새 질문의 수');
    await sleep(300);
    assert.equal(await hostEval(`window.__field.isConnected && document.activeElement === window.__field`), true, '조합하는 칸이 그대로다');
    assert.deepEqual(await cards(), ['ask2', 'ask3']);
    await send('Input.imeSetComposition', { text: '가입', selectionStart: 2, selectionEnd: 2 });
    await send('Input.insertText', { text: '가입' });
    await waitFor(async () => (await cards()).join() === 'ask2,ask3,ask4', '조합이 끝난 뒤 그림');
    assert.equal(await value(field('ask2')), '아니요, 가입');
    assert.equal(await hostEval(`document.activeElement.dataset.questionText`), 'ask2', '초점이 남는다');
    await send('Input.insertText', { text: '할 수 없습니다' });
    assert.equal(await value(field('ask2')), '아니요, 가입할 수 없습니다');
    await shot('05-쓰는-중');
  });

  await step('누르고 있는 사이에 새 질문이 와도 누른 버튼이 듣는다. [가정대로] 는 "저장했습니다"', async () => {
    const p = await place('[data-question-accept="ask4"]');
    await mouse('mousePressed', p);
    await ask(ai, doc, { text: '가입 뒤에 어느 화면으로 가나요?', assumed: '홈으로 간다', options: ['홈', '프로필'] });
    await waitFor(async () => (await button()).text === '4', '새 질문의 수');
    await sleep(300);
    await mouse('mouseReleased', p);
    await waitFor(async () => (await question(doc, 'ask4')).answers[0]?.how === 'assumed', '받아들임');
    await waitFor(async () => (await status()) === '저장했습니다', '상태 줄');
    await waitFor(async () => (await cards()).join() === 'ask2,ask3,ask5', '그림');
    assert.equal(await value(field('ask2')), '아니요, 가입할 수 없습니다');
  });

  await step('쓰는 사이 AI 가 대화창의 답을 적으면 그 답이 보이고 쓰던 글이 남는다. 사람이 답하면 접힌다', async () => {
    await ask(ai, doc, { question: 'ask2', text: '보호자가 동의하면 가입할 수 있다' }, 'answer');
    await waitFor(async () => /대화창에서 답함\(AI 가 적음\)/.test(await text(card('ask2'))), 'AI 가 적은 답');
    assert.equal(await value(field('ask2')), '아니요, 가입할 수 없습니다');
    await shot('06-AI-가-적은-답');
    await watch(doc, 1);
    await click('[data-question-send="ask2"]');
    await waitFor(async () => (await status()) === '답을 보냈습니다. Claude Code 가 곧 읽습니다', '상태 줄');
    await waitFor(async () => (await cards()).join() === 'ask3,ask5', '접힘');
  });

  await step('쓰는 사이 AI 가 질문을 지워도 쓰던 글이 남는다', async () => {
    await type(field('ask3'), '글도 지운다');
    await ask(ai, doc, { question: 'ask3' }, 'remove');
    await waitFor(async () => /이 질문은 지워졌습니다/.test(await text(card('ask3'))), '지워짐');
    assert.equal(await value(field('ask3')), '글도 지운다');
    await shot('07-지워진-질문');
    await click('[data-question-close="ask3"]');
    await waitFor(async () => (await cards()).join() === 'ask5', '버림');
  });

  await step('AI 가 적은 대화창의 답은 접을 때까지 보이고, [다시 답하기] 로 답을 더한다. AI 가 커서를 쥔 동안에도 된다', async () => {
    await ask(ai, doc, { question: 'ask5', text: '프로필로 간다' }, 'answer');
    await waitFor(async () => /프로필로 간다/.test(await text(card('ask5'))), 'AI 가 적은 답');
    assert.deepEqual(await button(), { hidden: false, waiting: false, text: '', name: '질문' });
    await click('[data-question-fold="ask5"]');
    await waitFor(async () => (await cards()).length === 0, '접힘');
    await click('#questions details summary');
    await sleep(200);
    await shot('08-답한-질문');
    await ops(ai, doc, [{ op: 'row.add', input: { list: 'scene', lines: ['AI 의 다음 장면'] } }]);
    await waitFor(async () => /작업 중/.test(await text('#band')), 'AI 가 커서를 쥠');
    await sleep(500);
    await click('[data-question-again="ask5"]');
    assert.equal(await hostEval(`document.activeElement.dataset.questionText`), 'ask5');
    await send('Input.insertText', { text: '홈으로 간다' });
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 });
    await waitFor(async () => (await question(doc, 'ask5')).answers.length === 2, '더한 답');
    const q = await question(doc, 'ask5');
    assert.equal(q.answers.find((a) => a.id === q.answer).text, '홈으로 간다');
    await waitFor(async () => /프로필로 간다.*홈으로 간다/.test(await text(card('ask5'))), '두 답');
    await shot('09-다시-답한-뒤');
    await ai('read_changes', { document: doc, done: true });
  });

  await step('[AI 에게 묻기]: 쓰면 늘어나고, 보내면 비고, AI 의 답은 접을 때까지 보인다', async () => {
    const height = () => hostEval(`document.getElementById('askText').getBoundingClientRect().height`);
    const one = await height();
    await type('#askText', '이 화면은 언제 끝나나요?\n디자인도 함께 하나요?\n순서를 알려 주세요');
    assert.ok((await height()) > one + 20, '글에 맞게 늘어난다');
    await shot('10-묻기');
    await click('#askSend');
    await waitFor(async () => (await status()) === '질문을 보냈습니다. Claude Code 가 곧 읽습니다', '상태 줄');
    assert.equal(await value('#askText'), '');
    assert.equal(await height(), one);
    await waitFor(async () => /AI 의 답이 아직 없습니다/.test(await text(card('ask6'))), '내 질문');
    assert.equal((await button()).waiting, false, '사람이 물은 것은 답할 질문이 아니다');
    await ask(ai, doc, { question: 'ask6', text: '오늘 끝납니다. 디자인은 다음입니다.' }, 'answer');
    await waitFor(async () => /오늘 끝납니다/.test(await text(card('ask6'))), 'AI 의 답');
    await shot('11-AI-의-답');
  });

  await step('새로 고쳐도 접은 것은 접혀 있고 보지 않은 답은 보인다', async () => {
    await show(core.keys.human);
    if (!(await text('#questionPane'))) await click('#sideQuestion');
    await waitFor(async () => (await cards()).join() === 'ask6', '남은 것');
    await click('[data-question-fold="ask6"]');
    await waitFor(async () => (await cards()).length === 0, '접힘');
  });

  await step('도는 토론: 띠의 [질문 1개] 로 탭을 열고, 답하면 다음 차례에 읽는다고 한다', async () => {
    const review = await chat('claude-code', { 'x-aic-chat': uuid(2) });
    const turn = (who, t, steps = []) => ops(who, doc, steps, { turn: t });
    await turn(ai, { do: 'ask', topic: '가입 화면을 몇 장으로 나눌지 정한다', after: 'new', words: ['처음 말씀'], members: ['검토'], rounds: 3 });
    const line = (await http(`/api/documents/${doc}/turns`)).turns.members[0].pasteLine;
    await watch(doc, 2);
    await turn(review, { do: 'join', as: /as:"([^"]+)"/.exec(line)[1] });
    await click('[data-turn="start"]:not(:disabled)');
    await waitFor(async () => /답을 기다리는 AI: 검토/.test(await text('#turnBand')), '도는 토론');
    await ask(review, doc, { text: '한 장에 다 넣을까요?', assumed: '두 장으로 나눈다' });
    await click('#sideQuestion');
    await waitFor(async () => (await text('#questionPane')) === '', '칸을 접음');
    await waitFor(async () => /질문 1개/.test(await text('#turnBand')), '띠의 버튼');
    await click('[data-turn="questions"]');
    await waitFor(async () => /검토\(Claude Code\)/.test(await text(card('ask7'))), '물은 참가자');
    await shot('12-토론-띠');
    await type(field('ask7'), '두 장으로 나눈다');
    await click('[data-question-send="ask7"]');
    await waitFor(async () => (await status()) === '답을 보냈습니다. 다음 차례에 읽습니다', '상태 줄');
    await waitFor(async () => !/질문 1개/.test(await text('#turnBand')), '띠의 버튼이 없어짐');
    await click('[data-turn="stop"]');
  });

  await step('영어 화면', async () => {
    await ask(ai, doc, { text: 'Which font should the sign-up page use?', assumed: 'Use the system font', options: ['System font', 'Noto Sans'] });
    await show(core.keys.human, 'en');
    assert.equal((await button()).name, 'Questions, 1 without an answer');
    if (!(await text('#questionPane'))) await click('#sideQuestion');
    await waitFor(async () => (await cards()).join() === 'ask8', '질문');
    assert.doesNotMatch(await text('#questionPane'), /[가-힣]/);
    assert.equal(await fits(), true);
    await shot('13-영어');
    await click('[data-question-accept="ask8"]');
    await waitFor(async () => (await status()) === 'Saved', '상태 줄');
  });

  await step('원격 사람(휴대폰)도 읽고 답한다. 답에 이름이 붙고 이 컴퓨터의 화면에도 바로 보인다', async () => {
    const phone = await http('/api/participants', { kind: 'human', name: '바다' });
    assert.equal((await http(`/api/documents/${doc}/participants`, { participant: phone.participant.id, allowed: true })).ok, true);
    await ask(ai, doc, { text: '가입 버튼은 무슨 색인가요?', assumed: '강조색으로 둔다', options: ['강조색', '검은색'] });
    await size(NARROW);
    await show(phone.key);
    assert.equal((await button()).text, '1');
    await click('#sideQuestion');
    await waitFor(async () => (await cards()).join() === 'ask9', '질문');
    // 토론의 띠와 팁 줄이 나와 칸이 아래로 밀린 뒤에 누른다
    await sleep(600);
    await click('[data-question-option="ask9 1"]');
    assert.equal(await value(field('ask9')), '검은색');
    assert.equal(await fits(), true);
    await shot('14-휴대폰');
    await click('[data-question-send="ask9"]');
    await waitFor(async () => (await status()) === '답을 저장했습니다. AI 가 이 작업을 다음에 읽을 때 봅니다', '상태 줄');
    const q = await question(doc, 'ask9');
    assert.deepEqual([q.answers[0].by, q.answers[0].from.name], ['remote', '바다']);
    await size(WIDE);
    await show(core.keys.human);
    if (!(await text('#questionPane'))) await click('#sideQuestion');
    await click('#questions details summary');
    await waitFor(async () => /바다 검은색/.test(await text(card('ask9'))), '이름');
  });

  /** 질문 하나를 남기고 그 id 를 준다. */
  const left = async (words) => {
    await ask(ai, doc, { text: words, assumed: '가정' });
    const id = (await read(doc)).at(-1).id;
    await waitFor(() => text(card(id)), id);
    return id;
  };

  await step('쓰던 질문이 지워지기 전이나 뒤에 다른 작업에 다녀와도 쓰던 글이 보인다', async () => {
    const s = await ai('create_document', { title: '다른 작업', plugin: 'aic.story' });
    const other = (await http(`/api/starts/${encodeURIComponent(s.start)}/choose`, { title: s.title })).start.document;
    const go = async (to, title) => {
      await hostEval(`openDocument(${JSON.stringify(to)})`);
      await waitFor(() => hostEval(`document.getElementById('workTitle').textContent === ${JSON.stringify(title)} && questionsNow !== null`), title);
      await sleep(600);
    };
    for (const when of ['먼저', '뒤에']) {
      const id = await left(`${when} 옮기는 질문`);
      await type(field(id), '쓰던 글');
      if (when === '뒤에') {
        await ask(ai, doc, { question: id }, 'remove');
        await waitFor(async () => /이 질문은 지워졌습니다/.test(await text(card(id))), '지워짐');
      }
      await go(other, '다른 작업');
      if (when === '먼저') await ask(ai, doc, { question: id }, 'remove');
      await go(doc, '회원 가입');
      assert.match(await text(card(id)), /이 질문은 지워졌습니다/, when);
      assert.equal(await value(field(id)), '쓰던 글', when);
      await click(`[data-question-close="${id}"]`);
    }
  });

  await step('저장된 뒤 응답을 잃어도 답과 질문이 한 번만 저장된다', async () => {
    const id = await left('응답을 잃는 질문');
    const count = (await read(doc)).length;
    /** 다음 POST 하나의 응답을 버린다. 코어는 이미 저장했다. */
    const lose = async () => {
      lost = 1;
      await send('Fetch.enable', { patterns: [{ urlPattern: '*/questions', requestStage: 'Response' }] });
    };
    await lose();
    await type(field(id), '한 번만');
    await click(`[data-question-send="${id}"]`);
    await waitFor(async () => /답을/.test(await status()), '상태 줄');
    assert.deepEqual([lost, (await question(doc, id)).answers.length], [0, 1]);
    await lose();
    await type('#askText', '한 번만 묻기');
    await click('#askSend');
    await waitFor(async () => /질문을/.test(await status()), '상태 줄');
    assert.deepEqual([lost, (await read(doc)).length, await text('#askError')], [0, count + 1, '']);
    await send('Fetch.disable');
  });

  await step('답 칸은 글이 길어져도, 칸이 좁아져도 글을 가리지 않는다', async () => {
    const ids = [await left('긴 답을 쓰는 질문'), await left('둘째 질문'), await left('셋째 질문')];
    const hidden = () => hostEval(`(() => { const e = document.querySelector(${JSON.stringify(field(ids[0]))}); return [e.scrollHeight - e.clientHeight, side.scrollHeight > side.clientHeight]; })()`);
    // 처음에는 스크롤 막대가 없고 글이 길어지면 생기는 높이로 본다. 막대가 생기면 칸이 좁아져 줄이 늘어난다
    const [width, height] = await hostEval('[innerWidth, innerHeight + side.scrollHeight - side.clientHeight + 40]');
    await size({ width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    await click(field(ids[0]));
    assert.equal((await hidden())[1], false);
    let scrolled = false;
    for (let i = 1; i <= 14; i += 1) {
      await send('Input.insertText', { text: `${i}번째로 적는 문장은 칸의 너비보다 조금 길게 적습니다. ` });
      const [cut, bar] = await hidden();
      assert.equal(cut, 0, `${i}번째 문장 뒤에 ${cut}px 가려짐`);
      scrolled ||= bar;
    }
    assert.equal(scrolled, true, '스크롤 막대가 생기는 길이까지 본다');
    for (const px of [500, 240, 300]) {
      await hostEval(`setSideWidth(${px}, false)`);
      await sleep(200);
      assert.equal((await hidden())[0], 0, `${px}px`);
    }
    await shot('15-긴-답');
    await hostEval(`setSideWidth(null, false)`);
    await send('Emulation.clearDeviceMetricsOverride');
  });

  await step('화면을 옮기면 그 화면의 질문만 펼쳐지고, 앞 화면의 질문은 접힌 칸에서 답한다. 쓰던 답은 옮겨도 있던 곳에 남는다', async () => {
    const s = await ai('create_document', { title: '두 화면', plugin: 'aic.story' });
    const two = (await http(`/api/starts/${encodeURIComponent(s.start)}/choose`, { title: s.title })).start.document;
    const added = await ai('add_instance', { document: two, request_id: `c-${(seq += 1)}`, base_revision: await base(two), package: 'aic.story', title: '둘째 화면' });
    assert.equal(added.ok, true, JSON.stringify(added));
    const move = async (to) => {
      const r = await http(`/api/documents/${two}/switch`, { requestId: `c-${(seq += 1)}`, base: await base(two), to });
      assert.equal(r.ok, true, JSON.stringify(r));
      await waitFor(() => hostEval(`shownInstance === '${to}'`), '화면 옮김');
    };
    await hostEval(`openDocument(${JSON.stringify(two)})`);
    await waitFor(() => hostEval(`documentId === ${JSON.stringify(two)} && shownInstance === 'p1'`), '작업이 열림');
    await ask(ai, two, { text: '첫 화면의 질문', assumed: '가정', screen: 'p1' });
    await ask(ai, two, { text: '쓰는 중인 질문', assumed: '가정', screen: 'p1' });
    await waitFor(async () => (await button()).text === '2', '수');
    if ((await text('#questionPane')) === '') await click('#sideQuestion');
    await type(field('ask2'), '쓰던 답');
    await move('p2');
    assert.deepEqual([await cards(), await value(field('ask2'))], [['ask2'], '쓰던 답']);
    assert.match(await text(card('ask2')), /화면: .+\(p1\)/);
    assert.deepEqual([(await button()).text, (await button()).waiting, (await button()).name], ['', false, '질문. 이 작업의 다른 질문 2개에 아직 답하지 않았습니다']);
    assert.equal(await hostEval(`getComputedStyle(document.getElementById('sideQuestion'), '::after').width`), '7px', '점');
    const fold = '#questions details > summary';
    assert.equal(await text(fold), '이 작업의 다른 질문 1개');
    assert.equal(await text(card('ask1')), '');
    await shot('16-다른-화면');
    await click(fold);
    await type(field('ask1'), '접힌 칸에서 답함');
    await click('[data-question-send="ask1"]');
    await waitFor(async () => (await question(two, 'ask1')).answers[0]?.text === '접힌 칸에서 답함', '저장됨');
    // 사람이 이 화면에서 물은 것은 이 화면의 것이다
    await type('#askText', '이 화면은 언제 끝나?');
    await click('#askSend');
    await waitFor(async () => (await question(two, 'ask3'))?.screen === 'p2', '묻기');
    assert.ok(await fits());
    await shot('17-접힌-칸에서-답한-뒤');
    await move('p1');
    await waitFor(async () => (await button()).text === '1', '첫 화면의 수');
    assert.equal(await value(field('ask2')), '쓰던 답');

    // 토론은 첫 화면의 것이다. 다른 화면에서도 띠가 화면을 적고 멈출 수 있다
    const review = await chat('claude-code', { 'x-aic-chat': uuid(3) });
    for (const n of [1, 3]) await watch(two, n);
    const asked = await ops(ai, two, [], { turn: { do: 'ask', topic: '둘째 토론', after: 'new', words: ['처음 말씀'], members: ['검토'], rounds: 2 } });
    assert.equal(asked.ok, true);
    const line = (await http(`/api/documents/${two}/turns`)).turns.members[0].pasteLine;
    await ops(review, two, [], { turn: { do: 'join', as: /as:"([^"]+)"/.exec(line)[1] } });
    await click('[data-turn="start"]:not(:disabled)');
    await waitFor(async () => /답을 기다리는 AI: 검토/.test(await text('#turnBand')), '도는 토론');
    assert.ok(!/토론하는 화면/.test(await text('#turnBand')));
    await move('p2');
    await waitFor(async () => /토론하는 화면: .+\(p1\)/.test(await text('#turnBand')), '띠의 화면');
    await shot('18-다른-화면의-띠');
    await click('[data-turn="screen"]');
    await waitFor(() => hostEval(`viewInstance?.id === 'p1' && shownInstance === 'p2'`), '보기');
    await click('[data-turn="questions"]');
    await waitFor(async () => (await text(card('ask2'))) !== '', '질문');
    await click('[data-turn="stop"]');
    await waitFor(async () => /토론하는 화면: .+\(p1\).*멈췄습니다/.test(await text('#turnBand')), '누른 곳에서 멈춘 것을 안다');
    await shot('19-다른-화면에서-멈춤');
    // 접힌 칸에서 답을 쓰다가 그 질문의 화면으로 오면 펼친 목록에 있다
    await ask(ai, two, { text: '둘째 화면의 질문', assumed: '가정', screen: 'p2' });
    await waitFor(async () => (await button()).text === '1', '둘째 화면의 수');
    await move('p1');
    await waitFor(async () => /멈췄습니다/.test(await text('#turnBand')), '토론의 화면');
    if ((await text(card('ask4'))) === '') await click(fold);
    await type(field('ask4'), '옮기기 전에 쓴 답');
    await move('p2');
    assert.deepEqual([await hostEval(`document.querySelector('[data-question="ask4"]').closest('details') === null`), await value(field('ask4')), await hostEval('document.activeElement.dataset.questionText')], [true, '옮기기 전에 쓴 답', 'ask4']);
  });

  await step('화면에 스크립트 오류가 없다', async () => assert.deepEqual(problems, []));
} catch (e) {
  exitCode = 1;
  console.log(`중단: ${e.stack ?? e.message}`);
} finally {
  console.log(`\n${passed} 통과. 화면 사진: ${shots}`);
  for (const w of watches) w.stop.abort();
  // Windows 에서는 kill 만으로 브라우저가 남는다. 먼저 스스로 끄게 한다
  if (ws) await Promise.race([send('Browser.close').catch(() => undefined), sleep(1500)]);
  browser.kill();
  await core.close().catch(() => undefined);
  await sleep(500);
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    // 브라우저가 파일을 놓기 전이면 임시 폴더는 남는다
  }
  process.exit(exitCode);
}
