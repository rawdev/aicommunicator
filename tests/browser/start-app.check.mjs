// 관리 창(start-app.md)을 실제 브라우저로 본다. npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/start-app.check.mjs
// aic start --background(소스)로 임시 데이터 폴더와 포트의 코어를 켜고 /start.html 을 연다. 다시 켜기와 끄기는 그 코어에 진짜로 보낸다. 토론이 도는지,
// 새 코어가 켜지지 않는지처럼 만들기 어려운 것만 브라우저 조종(Fetch)으로 답을 바꾼다.
// Edge 나 Chrome 이 필요하다(AIC_BROWSER). 포트는 AIC_PORT(기본 4461)와 그다음 번호를 쓰고, 화면 사진은 AIC_SHOTS 폴더에 남긴다.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.AIC_PORT ?? 4461);
const DEBUG = PORT + 1;
const U = `http://127.0.0.1:${PORT}`;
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
const aic = (...args) => execFileSync(process.execPath, ['--import', 'tsx', 'packages/cli/src/aic.ts', ...args, '--port', String(PORT), '--data', data], { cwd: root, stdio: 'ignore', env, windowsHide: true });
aic('start', '--background');
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, '--window-size=420,360', 'about:blank'], { stdio: 'ignore' });

let exitCode = 0;
let ws = null;
let id = 0;
let keys = null;
const waiting = new Map();
const problems = [];

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const i = ++id;
    waiting.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id: i, method, params }));
  });
}

// ---- 코어의 답을 바꾸는 곳 ----
/** 주소마다 바꿀 답. 없으면 코어에 그대로 보낸다. 'cut' 은 답이 없는 것이다. */
let fake = {};
/** 화면이 보낸 POST. */
let sent = [];
async function onPaused(p) {
  const at = new URL(p.request.url).pathname;
  if (p.request.method === 'POST') sent.push(at);
  const answer = fake[at];
  if (answer === undefined) return void (await send('Fetch.continueRequest', { requestId: p.requestId }).catch(() => undefined));
  if (answer === 'cut') return void (await send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'ConnectionRefused' }).catch(() => undefined));
  await send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: answer.status ?? 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(answer.body)).toString('base64') }).catch(() => undefined);
}

async function finish() {
  if (ws) await Promise.race([send('Browser.close').catch(() => undefined), sleep(1500)]);
  browser.kill();
  try {
    aic('stop');
  } catch {
    // 이미 꺼졌다
  }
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
const state = (busy = {}, more = {}) => ({ '/api/launch/state': { body: { ok: true, now: Date.now(), version: '1.31.0', restart: true, busy: { discussion: false, writing: false, ...busy }, ...more } } });
async function open(next = {}) {
  fake = next;
  sent = [];
  await send('Page.navigate', { url: 'about:blank' });
  await send('Page.navigate', { url: `${U}/start.html#key=${keys.human}` });
  await waitFor(() => run('!!document.querySelector("main h2")'), '관리 창');
}
const person = () => ({ authorization: `Bearer ${keys.human}` });
const pid = () => fetch(`${U}/api/process`, { headers: person() }).then((r) => r.json()).then((r) => r.pid, () => null);
const pages = async () => (await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json()).filter((x) => x.type === 'page');
const buttons = () => run('[...document.querySelectorAll("main button")].map((b) => b.textContent)');
const asked = (words) => waitFor(() => run(`document.querySelector("#ask").open && document.querySelector("#ask").innerText.includes(${JSON.stringify(words)})`), words);
const noOverflow = async () => assert.equal(await run('document.documentElement.scrollWidth <= innerWidth'), true, '가로로 넘친다');

const steps = [
  ['켜져 있다는 것과 버튼 셋이 작은 창에 다 보인다. 주소에 접속 구분자가 남지 않는다', async () => {
    await open(state());
    await sees('AIC 가 켜져 있습니다');
    await sees('버전 1.31.0');
    assert.deepEqual(await buttons(), ['AIC 화면 열기', '다시 켜기', '끄기']);
    assert.equal(await run('location.hash'), '');
    assert.equal(await run('document.documentElement.scrollHeight <= innerHeight'), true, '세로로 넘친다');
    await noOverflow();
    await shot('01-on');
  }],
  ['터미널에서 켠 코어면 [다시 켜기] 가 없다', async () => {
    await open(state({}, { restart: false }));
    await sees('AIC 가 켜져 있습니다');
    assert.deepEqual(await buttons(), ['AIC 화면 열기', '끄기']);
  }],
  ['[AIC 화면 열기] 는 작업 화면을 새 창으로 열고, 그 화면이 접속 구분자를 이어받는다', async () => {
    await open();
    await click('#screen');
    const page = await waitFor(async () => (await pages()).find((p) => p.url === `${U}/`), '작업 화면');
    const other = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => (other.onopen = r));
    const evaluate = (expression) => new Promise((r) => {
      other.onmessage = (e) => r(JSON.parse(e.data).result.result.value);
      other.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    });
    await waitFor(async () => (await evaluate('sessionStorage.getItem("aic-key")')) === keys.human, '접속 구분자');
    other.close();
    await fetch(`http://127.0.0.1:${DEBUG}/json/close/${page.id}`);
    await sees('AIC 가 켜져 있습니다');
  }],
  ['토론이 돌거나 AI 가 고치는 중이면 먼저 묻고, 그대로 두면 아무것도 보내지 않는다', async () => {
    for (const [busy, button, words, name] of [
      [{ discussion: true }, '#stop', '지금 끄면 토론이 멈춥니다', '02-ask-stop'], [{ writing: true }, '#stop', '지금 끄면 고치던 것이'],
      [{ discussion: true }, '#restart', '다시 켜는 동안 토론이 멈춥니다', '03-ask-restart'], [{ writing: true }, '#restart', '지금 다시 켜면 고치던 것이'],
    ]) {
      await open(state(busy));
      await click(button);
      await asked(words);
      if (name) await shot(name);
      await click('#keep');
      await sleep(300);
      assert.deepEqual(sent, []);
    }
  }],
  ['[다시 켜기] 는 새 프로세스를 켜고, 켜지면 창이 스스로 돌아온다. 두 번 눌러도 한 번만 보낸다', async () => {
    await open();
    const before = await pid();
    await run('document.querySelector("#restart").click(), document.querySelector("#restart").click()');
    await sees('다시 켜는 중입니다');
    await shot('04-restarting');
    assert.deepEqual(sent, ['/api/restart']);
    await sees('AIC 가 켜져 있습니다', 30_000);
    const after = await pid();
    assert.ok(after && after !== before, `${before} ${after}`);
    assert.deepEqual(await buttons(), ['AIC 화면 열기', '다시 켜기', '끄기']);
  }],
  ['30초 안에 켜지지 않으면 그렇다고 하고, 나중에 켜지면 돌아온다', async () => {
    await open();
    const real = await pid();
    fake = { '/api/restart': { body: { ok: true } } };
    await click('#restart');
    await sees('다시 켜는 중입니다');
    fake['/api/process'] = 'cut';
    await run('{ const now = Date.now; Date.now = () => now() + 31000; }');
    await sees('30초 안에 켜지지 않았습니다');
    await sees('core.log');
    await shot('05-slow');
    fake = { '/api/process': { body: { ok: true, pid: real + 1 } } };
    await sees('AIC 가 켜져 있습니다');
  }],
  ['다시 켜지 못하면 까닭을 보이고 창은 그대로다', async () => {
    await open({ '/api/restart': { status: 404, body: { error: 'This core does not restart on request' } } });
    await click('#restart');
    await asked('does not restart on request');
    await click('#close');
    await sees('AIC 가 켜져 있습니다');
  }],
  ['저장소를 읽지 못하는 동안에는 기다리고, 코어가 답하지 않으면 꺼졌다고 하고, 다시 답하면 돌아온다', async () => {
    await open();
    fake = { '/api/launch/state': { status: 500, body: { ok: false, error: 'Internal core error' } } };
    await sleep(6500);
    assert.ok((await text()).includes('AIC 가 켜져 있습니다'));
    fake = { '/api/launch/state': 'cut', '/api/process': 'cut' };
    await sees('AIC 가 꺼져 있습니다');
    await shot('06-gone');
    fake = {};
    await sees('AIC 가 켜져 있습니다');
  }],
  ['좁은 창, 어두운 화면, 영어 화면', async () => {
    await size(300, 500);
    await open(state());
    await noOverflow();
    await shot('07-narrow');
    await size(420, 320);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await open(state());
    await shot('08-dark');
    await send('Emulation.setEmulatedMedia', { features: [] });
    const language = (l) => fetch(`${U}/api/settings/language`, { method: 'POST', headers: { ...person(), 'content-type': 'application/json' }, body: JSON.stringify({ language: l }) });
    await language('en');
    await open(state());
    await sees('AIC is on');
    assert.equal(/[가-힣]/.test(await run('document.body.innerText + document.title')), false);
    assert.equal(await run('document.documentElement.scrollHeight <= innerHeight'), true, '세로로 넘친다');
    await shot('09-english');
    await language('ko');
  }],
  ['[끄기] 를 누르면 코어가 끝나고 다시 켜는 방법을 알린다. 아이콘으로 다시 켜면 돌아온다', async () => {
    await open();
    await click('#stop');
    await sees('AIC 를 껐습니다');
    await sees('AIC 아이콘을 두 번 누르세요');
    await shot('10-off');
    await waitFor(async () => (await pid()) === null, '코어가 끝남', 15_000);
    assert.equal(fs.existsSync(path.join(data, 'run.json')), false);
    aic('app');
    await sees('AIC 가 켜져 있습니다');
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
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }] });
  // 창 테두리와 제목 줄을 뺀 크기다
  await size(420, 320);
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
