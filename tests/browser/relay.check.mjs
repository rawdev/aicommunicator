// 중개기 띠(relay.md 6절)와 [닫기] 로 접은 위쪽 줄의 표시(rawdev 2026-12-09 "이 창이 안사라져. 닫기 버튼도 있으면 좋겠다")를 실제 코어와 브라우저로
// 본다. npm test 에는 넣지 않는다.
//   node tests/browser/relay.check.mjs
// 시작 틀로 만든 시험용 플러그인의 manifest 에 중개기 항목 둘(DB A, DB B)을 밝히고, 화면 왼쪽 아래에 그 둘을 부르는 버튼을 붙인다. 빈 데이터 폴더의
// connections.json 에 시험용 중개기(tests/fixtures/relay-server.mjs)를 이름만 바꾼 연결 둘(relay-a, relay-b)로 적고, 플러그인을 설치한 뒤 aic start
// (소스)를 켠다. 화면 안의 버튼을 실제 마우스로 눌러 부르고, 띠가 나오는지, [닫기] 를 누르면 띠가 위쪽 줄의 표시(이름과 등)로 접히는지, 접은 채로
// 부르면 등이 켜지는지, 표시를 누르면 띠가 다시 열리는지, 다른 중개기는 제 띠로 보이는지, 화면을 다시 읽으면 다시 띠로 보이는지, [끊기] 가 띠에
// 그대로 있는지 본다. Edge 나 Chrome 이 필요하다. 포트는 AIC_PORT(기본 4511)와 그다음 번호(브라우저 조종)를 쓴다. 화면 사진은 AIC_SHOTS 폴더에
// 남긴다. 화면의 글은 AIC_CHECK_LANG(기본 ko, en 도 된다)으로 본다. 키는 찍지 않는다.
import '../test-env.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.AIC_PORT ?? 4511);
const DEBUG = PORT + 1;
const U = `http://127.0.0.1:${PORT}`;
const PLUGIN = 'rawdev.relay-check';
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

/** 화면의 언어마다 보는 글. */
const L = {
  ko: { buttons: ['기록', '끊기', '닫기'], reopen: '누르면 띠를 다시 엽니다', idle: (n) => `${n}: 중개기 연결됨`, busy: (n) => `${n}: 중개기로 주고받는 중` },
  en: { buttons: ['Log', 'Disconnect', 'Close'], reopen: 'Click to open the relay bar again', idle: (n) => `${n}: relay connected`, busy: (n) => `${n}: exchanging data through the relay` },
}[LANG];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-relay-check-'));
const data = path.join(tmp, 'data');
const pluginDir = path.join(tmp, 'plugin');
fs.mkdirSync(data, { recursive: true });
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(shots, { recursive: true });

// 중개기 연결 둘. 같은 시험용 중개기를 이름과 가는 곳만 바꿔 띄운다
const RELAY = path.join(root, 'tests/fixtures/relay-server.mjs');
const relayDef = (name, destination) => ({ transport: 'stdio', command: process.execPath, args: [RELAY], relay: true, relayCallsPerHour: 100000, env: { AIC_TEST_RELAY: JSON.stringify({ name, maker: 'Check maker', destinations: [destination] }) } });
fs.writeFileSync(
  path.join(data, 'connections.json'),
  `${JSON.stringify({ 'relay-a': relayDef('Relay A', { name: 'Orders DB', host: 'orders.example.test' }), 'relay-b': relayDef('Relay B', { name: 'Archive DB', host: 'archive.example.test' }) }, null, 2)}\n`,
);

// 시험용 플러그인. 시작 틀에 중개기 항목 둘을 밝히고, 화면 왼쪽 아래에 각 중개기의 느린 읽기(slow)를 부르는 버튼을 둔다
const aic = (...args) => spawnSync(process.execPath, ['--import', 'tsx', 'packages/cli/src/aic.ts', ...args], { cwd: root, encoding: 'utf8' });
const made = aic('plugin', 'new', PLUGIN, pluginDir, '--title', 'Relay check');
if (made.status !== 0) {
  console.error(`플러그인 만들기 실패: ${made.stdout}${made.stderr}`);
  process.exit(1);
}
const manifestFile = path.join(pluginDir, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
manifest.requires.external = [
  { name: 'DB A', kind: 'relay', account: 'none', install: true, relay: { connection: 'relay-a', actions: ['slow'] } },
  { name: 'DB B', kind: 'relay', account: 'none', install: true, relay: { connection: 'relay-b', actions: ['slow'] } },
];
fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
const ui = path.join(pluginDir, 'ui', 'index.html');
const CALL_MS = 2500;
const buttons = `
<button id="call-a" type="button" style="position:fixed;left:8px;bottom:8px;width:60px;height:30px">A</button>
<button id="call-b" type="button" style="position:fixed;left:80px;bottom:8px;width:60px;height:30px">B</button>
<script>
document.getElementById('call-a').addEventListener('click', () => call('relayCall', { name: 'DB A', action: 'slow', input: { ms: ${CALL_MS} } }).catch(() => {}));
document.getElementById('call-b').addEventListener('click', () => call('relayCall', { name: 'DB B', action: 'slow', input: { ms: ${CALL_MS} } }).catch(() => {}));
</script>
`;
fs.writeFileSync(ui, fs.readFileSync(ui, 'utf8').replace('</body>', `${buttons}</body>`));
// 등록 사이트에 묻지 않게 닿지 않는 주소를 준다
const installed = aic('plugin', 'install', pluginDir, '--yes', '--data', data, '--registry', 'http://127.0.0.1:1');
if (installed.status !== 0) {
  console.error(`플러그인 설치 실패: ${installed.stdout}${installed.stderr}`);
  process.exit(1);
}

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
      // 브라우저나 중개기가 파일을 놓기 전이면 임시 폴더는 남는다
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
async function clickAt(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  // 설명(title)이 사진을 가리지 않게 마우스를 비켜 둔다
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 650, y: 600 });
}
async function hostClick(selector) {
  await waitFor(() => hostEval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && el.getClientRects().length > 0; })()`), selector);
  const p = await hostEval(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await clickAt(p.x, p.y);
}
/**
 * 플러그인 화면 왼쪽 아래의 버튼(A 또는 B)을 실제 마우스로 누른다. 버튼은 화면 안에 고정된 곳에 있다. 머리 없는 브라우저에서는 틀이 초점을 잃었을
 * 때 그 안에서 초점을 가졌던 버튼을 다시 누르면 첫 번 누름이 초점만 옮기고 click 이 되지 않는다(이 시험에서 확인, 호스트의 초점과 상관없음). 그래서
 * 먼저 화면의 빈 곳을 눌러 틀에 초점을 준 뒤 버튼을 누른다.
 */
async function frameButton(which) {
  await waitFor(() => hostEval(`frameReady === true && (frame.getAttribute('src') ?? '').includes('/plugin/${PLUGIN}/')`), '플러그인 화면', 15000);
  const r = await hostEval(`(() => { const r = frame.getBoundingClientRect(); return { left: r.left, bottom: r.bottom }; })()`);
  await clickAt(r.left + 400, r.bottom - 23);
  await clickAt(r.left + (which === 'A' ? 38 : 110), r.bottom - 23);
}
/** 화면 전체와, 위쪽 줄의 표시가 있으면 그 둘레를 세 배로 키운 사진. 남긴 파일의 경로를 찍는다. */
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const file = path.join(shots, `${name}.png`);
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  console.log(`      사진 ${file}`);
  const box = await hostEval(`(() => { const el = document.getElementById('relayMarks'); if (!el || el.hidden) return null; const r = el.getBoundingClientRect(); return { x: Math.max(0, r.left - 200), y: Math.max(0, r.top - 6), width: r.width + 420, height: r.height + 12 }; })()`).catch(() => null);
  if (box) {
    const z = await send('Page.captureScreenshot', { format: 'png', clip: { ...box, scale: 3 } });
    const zoomed = path.join(shots, `${name}-확대.png`);
    fs.writeFileSync(zoomed, Buffer.from(z.data, 'base64'));
    console.log(`      사진 ${zoomed}`);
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
  const mcp = async (name, args) => {
    const headers = { authorization: `Bearer ${keys.ai}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (!mcpSession) {
      const init = await fetch(`${U}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpId, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'relay-check', version: '1' } } }) });
      mcpSession = init.headers.get('mcp-session-id');
      await init.text();
      await (await fetch(`${U}/mcp`, { method: 'POST', headers: { ...headers, 'mcp-session-id': mcpSession }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) })).text();
    }
    const r = await fetch(`${U}/mcp`, { method: 'POST', headers: { ...headers, 'mcp-session-id': mcpSession }, body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpId, method: 'tools/call', params: { name, arguments: args } }) });
    const j = await r.json();
    if (j.error) throw new Error(JSON.stringify(j.error));
    const text = j.result.content[0].text;
    return text.startsWith('{') ? JSON.parse(text) : text;
  };

  // 작업 하나를 만든다(AI 가 열고 사람이 고른 것처럼)
  const opened = await mcp('create_document', { title: 'relay check', plugin: PLUGIN });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const chosen = await api(`/api/starts/${encodeURIComponent(opened.start)}/choose`, { title: opened.title });
  assert.equal(chosen.ok, true, JSON.stringify(chosen));
  const doc = chosen.start.document;
  const logLines = async () => (await api(`/api/documents/${doc}/relay-log`)).lines.length;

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
  await waitFor(() => hostEval(`document.getElementById('workTitle').textContent === 'relay check'`), '작업이 열림', 20000);

  /** 띠의 줄들. */
  const lines = () =>
    hostEval(`(() => {
      const bar = document.getElementById('relayBar');
      return { hidden: bar.hidden, lines: [...bar.querySelectorAll('.relay-line')].map((l) => ({ connection: l.dataset.relay, busy: l.dataset.relayBusy, text: l.querySelector('.text').textContent, buttons: [...l.querySelectorAll('button')].map((b) => b.textContent) })) };
    })()`);
  /** 위쪽 줄의 표시 하나. 없으면 null 이다. */
  const mark = (connection) =>
    hostEval(`(() => {
      const box = document.getElementById('relayMarks');
      const el = box.querySelector('[data-relay-mark="${connection}"]');
      if (box.hidden || !el) return null;
      const lamp = getComputedStyle(el.querySelector('.lamp'));
      const r = el.getBoundingClientRect();
      return { name: el.querySelector('.name').textContent, talking: el.dataset.talking, title: el.title, label: el.getAttribute('aria-label'), background: lamp.backgroundColor, border: lamp.borderTopColor, lampSize: lamp.width, fontSize: getComputedStyle(el).fontSize, inHeader: !!el.closest('header'), nextId: box.nextElementSibling?.id ?? null, groupLabel: box.getAttribute('aria-label'), focused: document.activeElement === el, visible: r.width > 0 && r.height > 0, marks: [...box.children].map((c) => c.dataset.relayMark) };
    })()`);
  const GREEN = 'rgb(31, 157, 85)';
  const BLACK = 'rgb(17, 17, 17)';

  let sentence = '';
  await step('처음 부르면 확인 창이 뜨고, [연결] 을 누르면 띠가 나온다. 호출 중에는 더 눈에 띄고, 줄에 [기록], [끊기], [닫기] 가 있다', async () => {
    await frameButton('A');
    await waitFor(() => hostEval(`!!document.querySelector('[data-relay-dialog="relay"]')`), '중개기 확인 창', 20000);
    await shot('01-확인-창');
    await hostClick('#dialogOk');
    const busy = await waitFor(async () => {
      const b = await lines();
      return !b.hidden && b.lines.length === 1 && b.lines[0].busy === '1' ? b : null;
    }, '주고받는 중의 띠', 15000);
    assert.equal(busy.lines[0].connection, 'relay-a');
    assert.deepEqual(busy.lines[0].buttons, L.buttons);
    assert.match(busy.lines[0].text, /Relay A/);
    assert.match(busy.lines[0].text, /Orders DB \(orders\.example\.test\)/);
    await shot('02-띠-주고받는-중');
    const idle = await waitFor(async () => {
      const b = await lines();
      return b.lines[0]?.busy === '0' ? b : null;
    }, '호출이 끝난 띠', 15000);
    sentence = idle.lines[0].text;
    assert.equal(await mark('relay-a'), null, '접기 전에는 위쪽 줄에 표시가 없다');
    assert.equal(await logLines(), 1, '중개기 호출 기록이 한 줄이다');
  });

  await step('[닫기] 를 누르면 띠가 사라지고, 위쪽 줄의 외부 연결 표시 자리 바로 왼쪽에 이름과 꺼진 등이 외부 연결 표시와 같은 모양으로 나온다. 설명은 띠의 글이다', async () => {
    await hostClick('[data-relay-close="relay-a"]');
    const m = await waitFor(() => mark('relay-a'), '접은 표시');
    assert.equal((await lines()).hidden, true, '띠가 숨는다');
    assert.equal(m.name, 'Relay A', '이름은 중개기의 이름이다');
    assert.equal(m.talking, 'false');
    assert.equal(m.background, BLACK);
    assert.equal(m.border, 'rgb(107, 114, 128)');
    assert.deepEqual([m.lampSize, m.fontSize], ['10px', '13px'], '외부 연결 표시와 같은 등 크기와 글 크기다');
    assert.equal(m.title, `${sentence}\n${L.reopen}`, '설명은 띠의 글 그대로다');
    assert.equal(m.label, L.idle('Relay A'));
    assert.ok(m.inHeader && m.visible, '위쪽 줄(header) 안에 보인다');
    assert.equal(m.nextId, 'linkLights', '외부 연결 표시 바로 왼쪽이다');
    assert.ok(m.focused, '초점이 표시로 간다');
    await shot('03-접은-표시-꺼짐');
  });

  await step('접은 채로 부르면 표시의 등이 켜지고 띠는 다시 나오지 않는다. 호출이 끝나면 등이 꺼진다', async () => {
    await frameButton('A');
    const on = await waitFor(async () => {
      const m = await mark('relay-a');
      return m?.talking === 'true' ? m : null;
    }, '켜진 등', 15000);
    assert.equal(on.background, GREEN);
    assert.equal(on.label, L.busy('Relay A'));
    assert.equal((await lines()).hidden, true, '호출 중에도 띠는 접힌 채다');
    await shot('04-접은-표시-켜짐');
    const off = await waitFor(async () => {
      const m = await mark('relay-a');
      return m?.talking === 'false' ? m : null;
    }, '꺼진 등', 15000);
    assert.equal(off.background, BLACK);
    assert.equal((await lines()).hidden, true);
    assert.equal(await logLines(), 2);
  });

  await step('표시를 누르면 띠가 다시 열리고 표시는 사라진다. 초점은 그 줄의 [닫기] 로 간다', async () => {
    await hostClick('[data-relay-mark="relay-a"]');
    const b = await waitFor(async () => {
      const x = await lines();
      return !x.hidden && x.lines.length === 1 ? x : null;
    }, '다시 연 띠');
    assert.equal(b.lines[0].connection, 'relay-a');
    assert.equal(b.lines[0].text, sentence);
    assert.equal(await mark('relay-a'), null);
    assert.equal(await hostEval(`document.getElementById('relayMarks').hidden`), true);
    assert.equal(await hostEval(`document.activeElement?.dataset.relayClose ?? null`), 'relay-a');
    await shot('05-다시-연-띠');
  });

  await step('다른 중개기는 하나를 접어 두어도 처음 부르면 제 띠로 보인다', async () => {
    await hostClick('[data-relay-close="relay-a"]');
    await waitFor(() => mark('relay-a'), '다시 접은 표시');
    await frameButton('B');
    await waitFor(() => hostEval(`!!document.querySelector('[data-relay-dialog="relay"]')`), '둘째 중개기의 확인 창', 20000);
    await hostClick('#dialogOk');
    const b = await waitFor(async () => {
      const x = await lines();
      return !x.hidden && x.lines.some((l) => l.connection === 'relay-b') ? x : null;
    }, '둘째 중개기의 띠', 15000);
    assert.deepEqual(b.lines.map((l) => l.connection), ['relay-b'], '띠에는 둘째 중개기만 있다');
    assert.match(b.lines[0].text, /Relay B/);
    const a = await mark('relay-a');
    assert.deepEqual(a.marks, ['relay-a'], '접은 첫째 중개기는 표시로 남는다');
    await shot('06-둘째-중개기-띠');
    await waitFor(async () => (await lines()).lines[0]?.busy === '0', '둘째 호출이 끝남', 15000);
  });

  await step('화면을 다시 읽으면 접은 줄도 다시 띠로 보인다(접은 상태는 이 창의 메모리에만 있다)', async () => {
    await send('Page.reload');
    await waitFor(() => hostEval(`document.getElementById('workTitle').textContent === 'relay check'`), '다시 연 작업', 20000);
    const b = await waitFor(async () => {
      const x = await lines();
      return !x.hidden && x.lines.length === 2 ? x : null;
    }, '두 줄의 띠', 15000);
    assert.deepEqual(b.lines.map((l) => l.connection).sort(), ['relay-a', 'relay-b']);
    assert.equal(await hostEval(`document.getElementById('relayMarks').hidden`), true);
    await shot('07-다시-읽은-화면');
  });

  await step('[끊기] 는 띠에 그대로 있다. 누르면 그 줄이 사라지고, 다 끊으면 띠도 표시도 없다', async () => {
    await hostClick('[data-relay-disconnect="relay-a"]');
    await waitFor(async () => (await lines()).lines.map((l) => l.connection).join() === 'relay-b', '첫째 줄이 사라짐', 15000);
    await hostClick('[data-relay-disconnect="relay-b"]');
    await waitFor(async () => (await lines()).hidden, '띠가 사라짐', 15000);
    assert.equal(await hostEval(`document.getElementById('relayMarks').hidden`), true);
    assert.deepEqual((await api(`/api/documents/${doc}/relays`)).relays, [], '코어에 살아 있는 중개기가 없다');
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
