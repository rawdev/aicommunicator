// 시작 창(start-app.md)을 실제 브라우저로 본다. npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/start-app.check.mjs
// aic start(소스)로 임시 데이터 폴더와 포트의 코어를 켜고 /start.html 을 연다. 이 컴퓨터에 앱이 있는지와 등록되었는지는 브라우저 조종(Fetch)으로 바꾸고,
// 앱을 열고 대화에 글을 넣고 등록하는 요청은 코어에 보내지 않는다. 그래서 실제 Claude 와 ChatGPT, 그 설정에 닿지 않는다. AI 의 연결은 임시 코어에 진짜로 붙는다.
// Edge 나 Chrome 이 필요하다(AIC_BROWSER). 포트는 AIC_PORT(기본 4461)와 그다음 번호를 쓰고, 화면 사진은 AIC_SHOTS 폴더에 남긴다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.AIC_PORT ?? 4461);
const DEBUG = PORT + 1;
const U = `http://127.0.0.1:${PORT}`;
const START = 'Please start working in AIC. Call start_work of the aic MCP server first.';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browserPath = [
  process.env.AIC_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
]
  .filter(Boolean)
  .find((p) => fs.existsSync(p));
if (!browserPath) {
  console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다');
  process.exit(2);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-start-app-'));
const data = path.join(tmp, 'data');
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(shots, { recursive: true });
const env = { ...process.env, AIC_NO_BROWSER: '1', AIC_NO_UPDATE_CHECK: '1', AIC_NO_CODEX_SERVER: '1', AIC_NO_CODEX_WATCH: '1', AIC_CODEX_BIN: path.join(tmp, 'missing-codex.exe'), AIC_LANG: 'ko', CLAUDE_CONFIG_DIR: tmp, CODEX_HOME: tmp, APPDATA: tmp };
for (const k of ['CODEX_THREAD_ID', 'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN']) delete env[k];
const core = spawn(process.execPath, ['--import', 'tsx', 'packages/cli/src/aic.ts', 'start', '--port', String(PORT), '--data', data], { cwd: root, stdio: 'ignore', env });
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, '--window-size=760,860', 'about:blank'], { stdio: 'ignore' });

let exitCode = 0;
let ws = null;
let id = 0;
let keys = null;
const waiting = new Map();
const problems = [];
const clients = [];

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const i = ++id;
    waiting.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id: i, method, params }));
  });
}

// ---- 코어의 답을 바꾸는 곳 ----
const READY = { installed: true, registered: true };
const both = () => ({ claude: { ...READY, route: 'claude-code' }, chatgpt: { ...READY, route: 'codex' } });
/** apps 는 이 컴퓨터의 앱, state 는 /state 와 처음 답에 덮어쓸 것이다. */
let fake = { apps: both(), state: {}, register: null, chats: [], opened: true, answer: 'sent' };
/** 화면이 보낸 POST. 실제 코어에는 choice 만 보낸다. */
let sent = [];
const real = async (p, init = {}) => (await fetch(`${U}/api/launch${p}`, { ...init, headers: { authorization: `Bearer ${keys.human}`, 'content-type': 'application/json' } })).json();
async function onPaused(p) {
  const at = new URL(p.request.url).pathname.slice('/api/launch'.length);
  let body;
  let status = 200;
  if (fake.down === 'core' && at === '/state') return void (await send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'ConnectionRefused' }).catch(() => undefined));
  try {
    if (fake.down === 'db' && at === '/state') throw new Error('Internal core error');
    if (p.request.method === 'POST') {
      const input = JSON.parse(p.request.postData);
      sent.push([at, input]);
      if (at === '/choice') body = await real(at, { method: 'POST', body: p.request.postData });
      else if (at === '/open') body = { ok: true, opened: fake.opened, line: START, now: Date.now() };
      else if (at === '/send') {
        await sleep(300);
        if (fake.answer === 'cut') throw new Error('끊긴 연결');
        if (fake.answer.startsWith('launch_')) [status, body] = [404, { ok: false, reason: fake.answer }];
        else body = { ok: true, sent: fake.answer, ...(input.chat ? { opened: fake.opened } : {}) };
      } else {
        await sleep(400);
        fake.apps[input.app].registered = fake.register.registered;
        body = { ok: true, apps: fake.apps, ...fake.register };
      }
    } else if (at === '/codex-chats') {
      if (fake.chats === null) throw new Error('Internal core error');
      body = { ok: true, chats: fake.chats };
    }
    else body = { ...(await real(at)), ...(at === '' ? { apps: fake.apps } : {}), ...fake.state };
  } catch (e) {
    // 코어가 답한 오류다
    status = 500;
    body = { ok: false, error: e.message };
  }
  await send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: status, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(body)).toString('base64') }).catch(() => undefined);
}

async function finish() {
  for (const c of clients) await c.close().catch(() => undefined);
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
  }, 700);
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
async function run(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
const text = () => run('document.querySelector("main").innerText');
const sees = (part, ms) => waitFor(async () => (await text()).includes(part), `"${part}"`, ms);
async function click(selector) {
  await waitFor(() => run(`!!document.querySelector(${JSON.stringify(selector)})`), selector);
  const p = await run(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...p, ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }) });
}
async function shot(name) {
  const { data: png } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(png, 'base64'));
}
async function size(width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
}
/** 새로 연다. 고른 앱은 코어에 남으므로 choice 로 정한다. */
async function open(next, choice = null) {
  fake = { apps: both(), state: {}, register: null, chats: [], opened: true, answer: 'sent', ...next };
  if (choice === null) fake.state = { choice: null, ...fake.state };
  else await real('/choice', { method: 'POST', body: JSON.stringify({ choice }) });
  sent = [];
  await send('Page.navigate', { url: 'about:blank' });
  await send('Page.navigate', { url: `${U}/start.html#key=${keys.human}` });
  await waitFor(() => run('!!document.querySelector("#pick-claude, main h2")'), '시작 창');
}
const noOverflow = async () => assert.equal(await run('document.documentElement.scrollWidth <= innerWidth'), true, '가로로 넘친다');

async function ai(name) {
  const c = new Client({ name, version: '1.0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${U}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${keys.ai}` } } }));
  clients.push(c);
  return c;
}
const tool = async (c, name, args) => (await c.callTool({ name, arguments: args })).content[0].text;

const steps = [
  ['처음 화면에서 앱을 고르면 한 줄과 새 대화 버튼이 나오고, 고른 것을 기억한다', async () => {
    await open({});
    assert.equal(await run('document.querySelector("section")'), null);
    assert.equal(await run('location.hash'), '');
    await shot('01-first');
    await click('#pick-claude');
    await sees('어느 대화에서 할까요?');
    assert.equal(await run('document.querySelector("code").textContent'), START);
    await shot('02-claude');
    await click('#open-claude');
    await sees('Claude 의 연결을 기다리는 중입니다.');
    assert.deepEqual(sent, [['/choice', { choice: 'claude' }], ['/open', { app: 'claude' }]]);
    await open({}, 'claude');
    assert.equal(await run('document.querySelector("#pick-claude").getAttribute("aria-pressed")'), 'true');
    await noOverflow();
  }],
  ['앱 하나만 있으면 없는 앱은 흐리고 받는 곳이 나온다', async () => {
    await open({ apps: { ...both(), chatgpt: { installed: false, registered: false, route: null } } });
    assert.deepEqual(await run('[...document.querySelectorAll(".card button")].map((b) => b.disabled)'), [false, true, true]);
    assert.equal(await run('document.querySelector(".card a").href'), 'https://chatgpt.com/download/');
    await shot('03-one-app');
  }],
  ['등록하지 않은 앱은 [연결하기] 를 눌러야 등록하고, 되면 앱을 다시 켜라고 알린다', async () => {
    const apps = both();
    apps.chatgpt.registered = false;
    await open({ apps, register: { registered: true, output: '' } });
    await click('#pick-chatgpt');
    await sees('ChatGPT 에 AIC 를 아직 연결하지 않았습니다.');
    await sleep(1800);
    assert.equal(sent.some(([p]) => p === '/register'), false);
    await shot('04-not-connected');
    await click('#register-chatgpt');
    await sees('연결하는 중입니다');
    await sees('완전히 끈 뒤 다시 켜세요');
    await sees('어느 대화에서 할까요?');
    await shot('05-connected-restart');
  }],
  ['등록하지 못하면 명령의 글을 보인다', async () => {
    const apps = both();
    apps.claude.registered = false;
    await open({ apps, register: { registered: false, output: 'Could not find the claude command. Install Claude Code and run this again, or run the command below yourself.' } });
    await click('#pick-claude');
    await click('#register-claude');
    await sees('Could not find the claude command');
    await shot('06-connect-failed');
  }],
  ['열린 대화가 없으면 그렇다고 하고, 있으면 이름과 작업을 보인다. AIC 가 넣지 못하는 대화에는 한 줄을 직접 보내라고 한다', async () => {
    await open({}, 'claude');
    await click('#way-claude-open');
    await sees('AIC 를 쓴 것이 없습니다');
    await shot('07-no-open-chat');
    await open({ state: { chats: [{ app: 'claude', name: '디자인 담당', number: null, work: '여행 책 표지', lastAt: new Date().toISOString(), ref: null }, { app: 'claude', name: null, number: 2, work: '아주 긴 이름의 작업이라 한 줄에 다 들어가지 않는 작업의 이름을 끝까지 적어 본 것', lastAt: null, ref: null }, { app: 'chatgpt', name: '다른 앱', number: null, work: 'x', lastAt: null }] } }, 'claude');
    await click('#way-claude-open');
    await sees('디자인 담당');
    const seen = await text();
    assert.ok(seen.includes('Claude 2') && !seen.includes('다른 앱') && seen.includes('직접 보내기') && seen.includes('쓰려는 대화에 아래 한 줄을 보내세요.'), seen);
    assert.equal(await run('(() => { const l = document.querySelector(".chats"); return l.scrollWidth <= l.clientWidth; })()'), true, '긴 작업 이름이 목록을 넘친다');
    assert.equal(await run('document.querySelector(".chats button")'), null);
    await shot('08-open-chats');
    await noOverflow();
  }],
  ['열린 대화를 누르면 시작하는 말을 넣고 결과를 알린다. 한 줄은 늘 아래에 있다', async () => {
    const chats = [{ app: 'claude', name: '디자인 담당', number: null, work: '여행 책 표지', lastAt: new Date().toISOString(), ref: 'r-1' }, { app: 'claude', name: null, number: 2, work: '다른 작업', lastAt: null, ref: null }];
    const LINE = `document.querySelector("code").textContent === ${JSON.stringify(START)}`;
    await open({ state: { chats } }, 'claude');
    await click('#way-claude-open');
    await sees('시작할 대화를 누르면');
    await shot('08b-pick-open-chat');
    await click('#send-r-1');
    await waitFor(() => run('document.querySelector("#send-r-1").disabled'), '넣는 동안 다시 누르지 못한다');
    await sees('그 대화에 시작하는 말을 넣었습니다.');
    await sees('Claude 의 연결을 기다리는 중입니다.');
    assert.deepEqual(sent, [['/send', { app: 'claude', ref: 'r-1' }]]);
    assert.equal(await run(LINE), true);
    await shot('08c-sent');
    // 스스로 다시 넣지 않는다
    await sleep(2000);
    assert.equal(sent.length, 1);
    for (const [answer, words, name] of [
      ['already', '다시 넣지 않았습니다'], ['queued', '그 대화를 열어 보세요'], ['waiting', '아직 넣지 못했습니다', '08d-waiting'], ['not_sent', '닿지 못해 넣지 않았습니다', '08e-not-sent'],
      ['unsure', '두 번 들어갈 수 있으니', '08f-unsure'], ['cut', '글이 이미 들어갔을 수 있으니'], ['launch_chat', '다시 골라 주세요', '08g-gone'],
    ]) {
      await open({ state: { chats }, answer }, 'claude');
      await click('#way-claude-open');
      await click('#send-r-1');
      await sees(words);
      assert.equal(await run(LINE), true, answer);
      assert.equal((await text()).includes('시작하는 말을 넣었습니다.'), answer === 'queued', answer);
      assert.equal((await text()).includes('기다리는 중입니다'), ['already', 'queued', 'waiting', 'unsure'].includes(answer), answer);
      await noOverflow();
      if (name) await shot(name);
    }
  }],
  ['전에 쓰던 대화는 ChatGPT 만 목록이 있고, 사람이 고를 때만 읽는다', async () => {
    await open({ chats: [{ id: '0199a6b1-7c3d-7000-8000-00000000abcd', title: '여행 계획 정리', updatedAt: '2026-12-20T03:00:00.000Z' }, { id: '0199a6b1-7c3d-7000-8000-00000000abce', title: '', updatedAt: null }] }, 'chatgpt');
    assert.ok(!(await text()).includes('여행 계획'));
    await click('#way-chatgpt-earlier');
    await sees('여행 계획 정리');
    await sees('제목 없는 대화');
    await shot('09-earlier');
    await click('#chat-0199a6b1-7c3d-7000-8000-00000000abcd');
    await sees('그 대화에 시작하는 말을 넣었습니다.');
    await sees('기다리는 중');
    await shot('09b-earlier-sent');
    assert.deepEqual(sent.at(-1), ['/send', { app: 'chatgpt', chat: '0199a6b1-7c3d-7000-8000-00000000abcd' }]);
    await click('#pick-claude');
    await click('#way-claude-earlier');
    await sees('Claude 에서 그 대화를 직접 열고');
    await open({ chats: null }, 'chatgpt');
    await click('#way-chatgpt-earlier');
    await sees('전에 쓰던 대화를 읽지 못했습니다.');
    const seen = await text();
    assert.ok(!seen.includes('Internal core error') && !seen.includes('대화를 찾지 못했습니다'), seen);
    await shot('09c-earlier-failed');
    fake.chats = [{ id: '0199a6b1-7c3d-7000-8000-00000000abcd', title: '여행 계획 정리', updatedAt: null }];
    await click('#way-chatgpt-new');
    await click('#way-chatgpt-earlier');
    await sees('여행 계획 정리');
  }],
  ['저장소를 읽지 못하는 동안에는 기다리고, 코어가 답하지 않으면 꺼졌다고 한다', async () => {
    await open({ down: 'db' }, 'claude');
    await sleep(6500);
    assert.ok((await text()).includes('어느 대화에서 할까요?'));
    fake.down = null;
    fake.state = { chats: [{ app: 'claude', name: '돌아온 대화', number: null, work: 'x', lastAt: null, ref: null }] };
    await click('#way-claude-open');
    await sees('돌아온 대화');
    fake.down = 'core';
    await sees('AIC 가 꺼져 있습니다');
  }],
  ['고르지 않은 앱이 시작하면 작업 화면이 따로 열리게 하고, 이 창은 그대로 둔다', async () => {
    await open({}, 'claude');
    await sleep(500);
    const codex = await ai('codex-mcp-client');
    assert.doesNotMatch(await tool(codex, 'start_work', { client: 'codex' }), /"screen": ?"already_open"/);
    await click('#pick-chatgpt');
    await sleep(500);
    await sees('어느 대화에서 할까요?');
    assert.match(await tool(await ai('gemini'), 'start_work', { client: 'other' }), /"screen": ?"not_opened"/);
  }],
  ['앱을 열지 못하면 직접 열라고 하고, 60초가 지나면 확인할 것을 보인다', async () => {
    await open({ opened: false }, 'claude');
    await click('#open-claude');
    await sees('앱을 열지 못했습니다');
    assert.ok(!(await text()).includes('아직 연결되지 않았습니다'));
    await run('{ const now = Date.now; Date.now = () => now() + 61000; }');
    await sees('아직 연결되지 않았습니다');
    await shot('10-slow');
  }],
  ['앱을 여는 주소가 없으면 새 대화를 직접 열라고 한다', async () => {
    const apps = both();
    apps.claude.route = null;
    await open({ apps }, 'claude');
    await sees('Claude 에서 새 대화를 열고 아래 한 줄을 보내세요.');
    assert.equal(await run('document.querySelector("#open-claude")'), null);
  }],
  ['둘 다 고르면 첫 앱이 작업을 연 뒤에 둘째 앱을 시작하고, 둘째 한 줄에 그 작업이 들어간다', async () => {
    await open({});
    await click('#pick-both');
    await sees('Claude 가 작업을 연 뒤에 시작합니다.');
    assert.equal(await run('document.querySelector("#open-chatgpt")'), null);
    await shot('11-both');
    const claude = await ai('claude-code');
    await tool(claude, 'start_work', { client: 'claude-code' });
    await sees('Claude 가 연결되었습니다.');
    await sees('작업 화면에서 작업을 고르거나');
    assert.equal(await run('document.querySelector("#open-chatgpt")'), null);
    const asked = await tool(claude, 'create_document', { title: '함께 쓰는 작업', plugin: 'aic.tree' });
    const start = /"start": ?"([^"]+)"/.exec(asked)?.[1];
    assert.ok(start, asked);
    const made = await (await fetch(`${U}/api/starts/${start}/choose`, { method: 'POST', headers: { authorization: `Bearer ${keys.human}`, 'content-type': 'application/json' }, body: JSON.stringify({ title: '함께 쓰는 작업' }) })).json();
    assert.equal(made.ok, true, JSON.stringify(made));
    const work = made.start.document;
    await tool(claude, 'read_changes', { document: work });
    // 있는 대화를 골라도 첫 앱의 작업이 들어간다
    fake.chats = [{ id: '0199a6b1-7c3d-7000-8000-00000000abcd', title: '여행 계획 정리', updatedAt: null }];
    await click('#way-chatgpt-earlier');
    await click('#chat-0199a6b1-7c3d-7000-8000-00000000abcd');
    await waitFor(() => sent.some(([p]) => p === '/send'), '넣는 요청');
    assert.deepEqual(sent.at(-1), ['/send', { app: 'chatgpt', chat: '0199a6b1-7c3d-7000-8000-00000000abcd', document: work }]);
    await sees('그 대화에 시작하는 말을 넣었습니다.');
    await click('#way-chatgpt-new');
    await click('#open-chatgpt');
    await waitFor(() => sent.some(([p]) => p === '/open'), '여는 요청');
    assert.deepEqual(sent.at(-1), ['/open', { app: 'chatgpt', document: work }]);
    assert.ok((await run('document.querySelector("[data-app=chatgpt] code").textContent')).includes(`open the work ${work} `));
    await shot('12-both-second');
    const codex = await ai('codex-mcp-client');
    await tool(codex, 'start_work', { client: 'codex' });
    await sees('둘 다 준비되었습니다.');
    assert.equal(await run('location.pathname'), '/start.html');
    await shot('13-both-ready');
    // 새로 고치거나 창을 다시 열면 일하고 있는 대화를 이어 쓸 수 있다
    await tool(codex, 'read_changes', { document: work });
    fake.state = {};
    await send('Page.reload');
    await sees('Claude 가 이미 작업을 하고 있습니다: 함께 쓰는 작업');
    assert.equal(await run('document.querySelector("#keep-chatgpt")'), null);
    await shot('13b-both-again');
    await click('#keep-claude');
    await click('#keep-chatgpt');
    await sees('둘 다 준비되었습니다.');
  }],
  ['좁은 창과 어두운 화면, 영어 화면', async () => {
    await size(360, 800);
    await open({}, 'both');
    await sees('어느 대화에서');
    await noOverflow();
    await shot('14-narrow');
    await size(760, 860);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await open({}, 'claude');
    await shot('15-dark');
    await send('Emulation.setEmulatedMedia', { features: [] });
    const language = (l) => fetch(`${U}/api/settings/language`, { method: 'POST', headers: { authorization: `Bearer ${keys.human}`, 'content-type': 'application/json' }, body: JSON.stringify({ language: l }) });
    await language('en');
    await open({ chats: [] }, 'chatgpt');
    await click('#way-chatgpt-earlier');
    await sees('No earlier chats were found.');
    assert.equal(/[가-힣]/.test(await run('document.body.innerText + document.title')), false);
    await shot('16-english');
    await language('ko');
  }],
  ['앱 하나면 AI 가 연결된 뒤 이 창이 작업 화면이 된다', async () => {
    await open({}, 'claude');
    // 이 창이 알림을 듣고 있어 start_work 가 화면을 하나 더 열지 않는다
    const claude = await ai('claude-code');
    await sleep(500);
    assert.match(await tool(claude, 'start_work', { client: 'claude-code' }), /"screen": ?"already_open"/);
    await sees('Claude 가 연결되었습니다. 작업 화면으로 갑니다.');
    await waitFor(() => run('location.pathname === "/" && !!document.querySelector("#status")'), '작업 화면');
    await sleep(1200);
    await shot('17-work-screen');
  }],
  ['[AIC 끄기] 는 토론이 돌거나 AI 가 고치는 중이면 먼저 묻고, 아니면 바로 끈다', async () => {
    await open({ state: { busy: { discussion: true, writing: false } } }, 'claude');
    await click('#stop');
    await waitFor(() => run('document.querySelector("#ask").open && document.querySelector("#ask").innerText.includes("토론하는 중")'), '묻는 창');
    await shot('18-ask-stop');
    await click('#keep');
    assert.equal((await fetch(`${U}/start.html`)).status, 200);
    fake.state = { busy: { discussion: false, writing: false } };
    await click('#stop');
    await sees('AIC 를 껐습니다');
    await shot('19-off');
    await waitFor(() => core.exitCode !== null, '코어가 끝남', 15000);
  }],
];

try {
  await waitFor(() => fetch(`${U}/start.html`).then((r) => r.ok), '코어', 60_000);
  keys = JSON.parse(fs.readFileSync(path.join(data, 'keys.json'), 'utf8'));
  const page = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json()).find((x) => x.type === 'page'), '브라우저', 20_000);
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    } else if (m.method === 'Fetch.requestPaused') void onPaused(m.params);
    else if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/launch*' }] });
  await size(760, 860);
  for (const [name, fn] of steps) {
    await fn();
    console.log(`ok  ${name}`);
  }
  assert.deepEqual(problems, [], '화면의 오류');
  console.log(`모두 통과: ${steps.length}단계`);
} catch (e) {
  exitCode = 1;
  console.error(`실패: ${e.stack}`);
  if (problems.length) console.error(problems.join('\n'));
  if (ws) {
    await shot('failed').catch(() => undefined);
    console.error(await text().catch(() => ''));
  }
} finally {
  await finish();
}
