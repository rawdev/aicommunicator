// 다른 화면을 넣은 발표 자료(docs/ko/plugins/html-slides.md 22절, 코어 032 30절 15번)를 실제 코어로 저장하고, 내려받은 파일을 디스크에서
// 실제 브라우저로 열어 본다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-html-slides/check/compose.check.mjs
// 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다. 포트는 AIC_PORT, 기본 4476, 브라우저 조종은 그 다음 번호).
// 작업은 AI 가 MCP 로 만든다. 발표 자료의 첫 페이지에 작업의 파일을 쓰는 PNG 를, 다음 페이지들에 마인드맵, 효과음, 애니메이션, 순서도를 넣고
// save_output 으로 저장한 뒤, 사람의 키로 HTTP 로 내려받아 file:// 로 연다. 페이지는 1920×1080 을 창에 맞춰 줄인 것이므로 부분의 확대, 끌기,
// 누르기가 줄어든 페이지에서 맞는지, 숨은 페이지에서 켠 부분이 그 페이지가 보일 때 맞춰지는지, 부분 안의 누르기와 키가 페이지를 넘기지 않는지
// 본다. Edge 나 Chrome 이 필요하다(AIC_BROWSER). 화면 사진과 파일은 AIC_SHOTS 의 폴더에 남긴다.
// 효과음은 파일을 연 뒤 AudioContext 를 감싸 부른 것을 적는다(조종 쪽에서 넣으므로 CSP 와 무관하다).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, PluginRunner } from '../../core/src/index.ts';
import { startCoreServer } from '../../core/src/host/server.ts';
import { stopPngRenderer } from '../../core/src/render/png.ts';
import { encodePng } from '../../../tests/fixtures/image-encode.ts';
import { choose } from '../../../tests/e2e/start-helper.ts';

process.env.AIC_NO_BROWSER = '1';
const packages = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.AIC_PORT ?? 4476);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-slides-compose-check-'));
const shots = process.env.AIC_SHOTS ?? null;
if (shots) fs.mkdirSync(shots, { recursive: true });

const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find((p) => fs.existsSync(p));
if (!browserPath) { console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다'); process.exit(2); }

// ---- 코어 ----
const runner = await PluginRunner.create();
const loaded = ['html-slides', 'mindmap', 'sfx', 'animation', 'flowchart', 'png'].map((name) => runner.load(path.join(packages, `plugin-${name}`)));
const plugins = new Map(loaded.map((p) => [p.manifest.id, p]));
const storage = await openStorage('sqlite::memory:');
const auth = new Auth(storage);
await auth.ensureDefaults();
const aiKey = await auth.issue(AI_ID);
const humanKey = await auth.issue(HUMAN_ID);
const engine = new Engine(storage, runner, plugins);
const server = await startCoreServer({ engine, auth, plugins, port: PORT, language: 'en' });
const ai = new Client({ name: 'slides-compose-check', version: '1.0' });
await ai.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
const call = async (tool, args) => JSON.parse((await ai.callTool({ name: tool, arguments: args })).content[0].text);
const api = async (p, body) =>
  (await fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })).json();
let n = 0;
const rid = () => `slides-compose-check-${(n += 1)}`;
const latestOf = async (doc) => (await api(`/api/documents/${doc}/waiting`)).latest;
let editing = 'p1';
async function apply(doc, instance, steps) {
  // 조작은 편집 인스턴스에만 된다. 사람이 화면에서 바로 옮긴 뒤 보낸다
  if (editing !== instance) {
    const moved = await api(`/api/documents/${doc}/switch`, { requestId: rid(), base: await latestOf(doc), to: instance });
    assert.equal(moved.switched, true, JSON.stringify(moved));
    editing = instance;
  }
  const r = await call('apply_operation', { document: doc, request_id: rid(), base_revision: await latestOf(doc), instance, steps });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}
async function add(doc, pkg, title, steps) {
  const added = await call('add_instance', { document: doc, request_id: rid(), base_revision: await latestOf(doc), package: pkg, title });
  assert.equal(added.ok, true, JSON.stringify(added));
  if (steps.length) await apply(doc, added.instance, steps);
  return added.instance;
}

// ---- 작업 ----
// PNG 의 그림은 한 빛깔이다. 브라우저의 화면 사진에서 그 빛깔이 보이는지로 파일이 합쳐졌는지 본다
const PHOTO = [255, 128, 0, 255];
const TITLE = 'Field deck </script><script>alert(1)</script>';
const made = await choose(server.url, humanKey, await call('create_document', { title: 'Slides compose check', plugin: 'aic.html-slides' }));
assert.equal(made.ok, true, JSON.stringify(made));
const doc = made.documentId;
const deck = made.instance;
const map = await add(doc, 'aic.mindmap', 'Plan', [
  { op: 'node.add', as: '$c', input: { title: 'Plan </script> map' } },
  { op: 'node.add', as: '$a', input: { parent: '$c', title: 'People' } },
  { op: 'node.add', as: '$b', input: { parent: '$c', title: 'Places' } },
  { op: 'node.add', input: { parent: '$a', title: 'Hero' } },
  { op: 'node.add', input: { parent: '$a', title: 'Rival' } },
  { op: 'node.add', input: { parent: '$b', title: 'Harbor' } },
]);
const sounds = await add(doc, 'aic.sfx', 'Sounds', [{ op: 'sample.add', input: { sample: 'retro' } }]);
const moving = await add(doc, 'aic.animation', 'Ball', [
  { op: 'canvas.start', input: { width: 200, height: 120, reason: 'check' } },
  { op: 'part.add', as: '$b', input: { shape: 'circle', cx: 100, cy: 90, r: 14, fill: '#e53935', name: 'ball' } },
  { op: 'key.set', input: { part: '$b', at: 0, move: [0, 0] } },
  { op: 'key.set', input: { part: '$b', at: 0.5, move: [0, -60] } },
  { op: 'key.set', input: { part: '$b', at: 1, move: [0, 0] } },
]);
const flow = await add(doc, 'aic.flowchart', 'Flow', [{ op: 'flow.mermaid', input: { text: 'flowchart TB\n  a([Start]) --> b[Check the report]\n  b --> c{Good?}\n  c -->|yes| d([Done])\n  c -->|no| b' } }]);
const photo = await add(doc, 'aic.png', 'Photo', []);
const photoFile = path.join(tmp, 'photo.png');
fs.writeFileSync(photoFile, encodePng(240, 160, { color: PHOTO }));
const got = await call('add_file', { document: doc, path: photoFile });
assert.equal(got.ok, true, JSON.stringify(got));
await apply(doc, photo, [{ op: 'canvas.start', input: { image: { file: got.file.id } } }]);
// 첫 페이지의 PNG 는 처음부터 보이는 부분이고, 나머지는 숨은 페이지에서 켜진다. 표시는 제목 아래의 빈 곳을 채운다(AI 안내의 권고, rawdev
// 2026-12-05 "채우도록 바꿔"). 1쪽은 제목과 글 아래 1600×540, 2쪽부터는 제목 아래 1680×840 이다(쪽 안쪽 여백 60 과 120 을 뺀 너비).
// 순서도의 표시는 높이 없이 너비만 준다. 키워 채우는 무대(data-aic-grow)에서는 그 너비에 맞춘 그림의 높이를 얻는다(FLOW_W)
const mark = (id, style) => `<div data-aic-screen="${id}" style="${style}"></div>`;
const FLOW_W = 420;
const SLIDES = [
  `<div class="cover"><h1>Field deck</h1><p>Other screens of this work on the pages.</p>${mark(photo, 'width:1600px;height:540px')}</div>`,
  `<div class="pg"><h2>Plan</h2>${mark(map, 'width:1680px;height:840px')}</div>`,
  `<div class="pg"><h2>Sounds</h2>${mark(sounds, 'width:1680px;height:840px')}</div>`,
  `<div class="pg"><h2>Ball</h2>${mark(moving, 'width:1680px;height:840px')}</div>`,
  `<div class="pg"><h2>Flow</h2>${mark(flow, `width:${FLOW_W}px`)}</div>`,
];
const CSS = '.aic-slide{background:#ffffff;font-family:system-ui,sans-serif}.cover{padding:120px 160px}.cover h1{font-size:120px;margin:0}.cover p{font-size:40px}.pg{padding:60px 120px}.pg h2{font-size:64px;margin:0 0 32px}';
await apply(doc, deck, [{ op: 'deck.write', input: { slides: SLIDES, css: CSS, title: TITLE, lang: 'en' } }]);

// ---- 브라우저 ----
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', '--autoplay-policy=no-user-gesture-required', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, 'about:blank'], { stdio: 'ignore' });
let list;
for (let i = 0; i < 150; i += 1) { try { list = await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json(); if (list.find((t) => t.type === 'page')) break; } catch {} await sleep(100); }
const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let seq = 0;
const waits = new Map();
const problems = [];
const requests = [];
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const i = (seq += 1);
  waits.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
  ws.send(JSON.stringify({ id: i, method, params }));
});
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) { waits.get(m.id)?.(m); waits.delete(m.id); return; }
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) problems.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  if (m.method === 'Log.entryAdded' && (m.params.entry.level === 'error' || m.params.entry.level === 'warning')) problems.push(`${m.params.entry.text}${m.params.entry.url ? ` (${m.params.entry.url})` : ''}`);
  if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request.url);
};
await send('Runtime.enable');
await send('Page.enable');
await send('Log.enable');
await send('Network.enable');
let W = 1200;
let H = 800;
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
// 파일의 스크립트나 그림이 CSP 에 막히면 securitypolicyviolation 이 난다. 그것을 적어 둘 귀를 보는 쪽에만 단다
await send('Page.addScriptToEvaluateOnNewDocument', { source: "window.__violations = []; document.addEventListener('securitypolicyviolation', (e) => window.__violations.push(e.violatedDirective + ' ' + e.blockedURI));", worldName: 'listen' });

async function waitFor(fn, what, ms = 10000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(100);
  }
  throw new Error(`기다리다 끝남: ${what}${last ? ` (${last.message})` : ''}`);
}
const main = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
const violations = async () => {
  const listen = await send('Page.createIsolatedWorld', { frameId: (await send('Page.getFrameTree')).frameTree.frame.id, worldName: 'listen' });
  const r = await send('Runtime.evaluate', { expression: 'JSON.stringify(window.__violations || null)', contextId: listen.executionContextId, returnByValue: true });
  return JSON.parse(r.result.value);
};
const mouse = (type, p, buttons) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons, clickCount: 1 });
async function clickAt(q) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, buttons: 0 }); await mouse('mousePressed', q, 1); await mouse('mouseReleased', q, 0); await sleep(200); }
async function dragBy(p, dx, dy) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, buttons: 0 });
  await mouse('mousePressed', p, 1);
  for (let i = 1; i <= 5; i += 1) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x + (dx * i) / 5, y: p.y + (dy * i) / 5, button: 'left', buttons: 1 });
  await mouse('mouseReleased', { x: p.x + dx, y: p.y + dy }, 0);
  await sleep(200);
}
async function wheelAt(p, deltaY, modifiers = 0) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, buttons: 0 });
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p.x, y: p.y, deltaX: 0, deltaY, modifiers });
  await sleep(400);
}
const KEYS = { ArrowRight: ['ArrowRight', 39], ArrowLeft: ['ArrowLeft', 37], Home: ['Home', 36], End: ['End', 35], ' ': ['Space', 32], Enter: ['Enter', 13] };
async function press(key) {
  const [code, vk] = KEYS[key];
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await sleep(150);
}
const saved = [];
async function shot(name) {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  const bytes = Buffer.from(s.data, 'base64');
  if (shots) { fs.writeFileSync(path.join(shots, name), bytes); saved.push(path.join(shots, name)); }
  return bytes;
}
const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push(`통과: ${name}`);
  } catch (e) {
    results.push(`실패: ${name}: ${e.message}`);
    process.exitCode = 1;
  }
  console.log(`  [${results.at(-1).slice(0, 2)}] ${name.slice(0, 50)}`);
}

// 부분은 페이지 차례대로 0 PNG(그림, 1쪽), 1 마인드맵(2쪽), 2 효과음(3쪽), 3 애니메이션(4쪽), 4 순서도(그림, 5쪽)다
const PARTS = ['aic.picture', 'aic.mindmap', 'aic.sfx', 'aic.animation', 'aic.picture'];
const PAGE_OF = [0, 1, 2, 3, 4];
const partQ = (i) => `document.querySelectorAll('[data-aic-part]')[${i}]`;
const index = () => main('window.aicDeck.index()');
const scale = () => main(`Number(getComputedStyle(document.documentElement).getPropertyValue('--aic-scale'))`);
/** i 번째 부분의 화면 자리와 페이지 안의 크기(줄기 전의 CSS 픽셀). */
const partBox = (i) => main(`(() => { const p = ${partQ(i)}; const s = p.querySelector('[data-aic-stage]'); const r = s.getBoundingClientRect(); const page = p.closest('.aic-slide').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2, ow: s.offsetWidth, oh: s.offsetHeight, partH: p.offsetHeight, inside: r.left >= page.left - 1 && r.top >= page.top - 1 && r.right <= page.right + 1 && r.bottom <= page.bottom + 1, aicH: p.style.getPropertyValue('--aic-h') }; })()`);
/** i 번째 부분이 보는 곳. svg 는 viewBox, 그림은 img 의 transform 이다. */
const partView = (i) => main(`(() => { const s = ${partQ(i)}.querySelector('[data-aic-stage]'); const svg = s.querySelector('svg'); return svg ? svg.getAttribute('viewBox') : s.querySelector('img').style.transform; })()`);
/** 화면의 점(x, y) 아래에 있는 그림의 점. svg 는 viewBox 로, 그림은 transform 으로 푼다. 페이지가 줄어든 만큼(화면 크기 / 페이지 안 크기)을 나눈다. */
const pointUnder = (i, x, y) => main(`(() => {
  const s = ${partQ(i)}.querySelector('[data-aic-stage]'); const r = s.getBoundingClientRect(); const k = r.width / s.offsetWidth;
  const lx = (${x} - r.left) / k; const ly = (${y} - r.top) / k; const svg = s.querySelector('svg');
  if (svg) { const [a, b, w, h] = svg.getAttribute('viewBox').split(' ').map(Number); return { x: a + (lx / s.offsetWidth) * w, y: b + (ly / s.offsetHeight) * h }; }
  const m = /translate\\((-?[\\d.e+-]+)px, (-?[\\d.e+-]+)px\\) scale\\(([\\d.e+-]+)\\)/.exec(s.querySelector('img').style.transform);
  const [tx, ty, z] = m.slice(1).map(Number); return { x: (lx - tx) / z, y: (ly - ty) / z };
})()`);
const near = (a, b, what, eps = 0.5) => assert.ok(Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps, `${what}: ${JSON.stringify(a)} 와 ${JSON.stringify(b)}`);
const partButton = async (i, act) => {
  const p = await main(`(() => { const r = ${partQ(i)}.querySelector('[data-aic-act="${act}"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await clickAt(p);
};
const navButton = async (cls) => {
  const p = await main(`(() => { const r = document.querySelector('.aic-slide:not([hidden]) .${cls}').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await clickAt(p);
};
const scaleOf = (transform) => Number(/scale\(([\d.e+-]+)\)/.exec(transform)?.[1]);
/** 화면 사진(8비트 RGB 나 RGBA, 비월 없음 PNG)의 (x, y) 빛깔 [r, g, b]. html 디자인의 check/compose.check.mjs 와 같다. */
function pixelAt(png, x, y) {
  let at = 8;
  let ihdr = null;
  const idat = [];
  while (at < png.length) {
    const len = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') ihdr = { w: data.readUInt32BE(0), h: data.readUInt32BE(4), bit: data[8], color: data[9], interlace: data[12] };
    if (type === 'IDAT') idat.push(data);
    at += 12 + len;
  }
  assert.ok(ihdr && ihdr.bit === 8 && (ihdr.color === 2 || ihdr.color === 6) && ihdr.interlace === 0, `읽지 못하는 PNG: ${JSON.stringify(ihdr)}`);
  const bpp = ihdr.color === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = ihdr.w * bpp;
  let prev = Buffer.alloc(stride);
  let row = prev;
  for (let r = 0; r <= y; r += 1) {
    const f = raw[r * (stride + 1)];
    const line = Buffer.from(raw.subarray(r * (stride + 1) + 1, (r + 1) * (stride + 1)));
    for (let i = 0; i < stride; i += 1) {
      const a = i >= bpp ? line[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      const add = f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : f === 4 ? (pa <= pb && pa <= pc ? a : pb <= pc ? b : c) : 0;
      line[i] = (line[i] + add) & 255;
    }
    prev = line;
    row = line;
  }
  return [row[x * bpp], row[x * bpp + 1], row[x * bpp + 2]];
}

// ---- 저장과 내려받기 ----
let filePath = null;
let fileText = null;
await step('AI 가 save_output(format html)으로 발표 자료를 저장하고, 사람의 키로 GET .../outputs/<id>/file 로 받는다', async () => {
  const out = await call('save_output', { document: doc, instance: deck, format: 'html' });
  assert.equal(out.ok, true, JSON.stringify(out));
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${out.output}/file`, { headers: { authorization: `Bearer ${humanKey}` } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
  fileText = await res.text();
  assert.equal([...fileText.matchAll(/<script>/g)].length, 5, '고정 스크립트는 마인드맵, 효과음, 애니메이션, 그림, 이동 스크립트의 다섯');
  filePath = path.join(tmp, 'slides-compose.html');
  fs.writeFileSync(filePath, fileText);
  if (shots) { fs.writeFileSync(path.join(shots, 'slides-compose.html'), fileText); saved.push(path.join(shots, 'slides-compose.html')); }
  results.push(`알림: 저장한 글 ${out.bytes} 바이트, 파일을 합쳐 내려받은 파일 ${Buffer.byteLength(fileText)} 바이트`);
});

// ---- 디스크의 파일을 연다 ----
const fileUrl = filePath ? pathToFileURL(filePath).href : null;
let problemsBefore = 0;
await step('파일을 file:// 로 열면 다섯 부분이 모두 켜지고, 첫 페이지만 보이며, 페이지는 창에 맞춰 줄어든다(1200×800 이면 0.625 배)', async () => {
  assert.ok(fileUrl, '받은 파일이 있어야 한다');
  problemsBefore = problems.length;
  requests.length = 0;
  await send('Page.navigate', { url: fileUrl });
  await waitFor(() => main(`document.readyState === 'complete' && document.querySelectorAll('[data-aic-part][data-aic-started]').length === 5 && !!window.aicDeck`), '다섯 부분과 이동 스크립트가 켜짐');
  await sleep(500);
  assert.equal(await main('document.title'), TITLE);
  assert.deepEqual(await main(`[...document.querySelectorAll('[data-aic-part]')].map((p) => p.getAttribute('data-aic-part'))`), PARTS);
  assert.deepEqual(await main(`[...document.querySelectorAll('[data-aic-part]')].map((p) => [...document.querySelectorAll('.aic-slide')].indexOf(p.closest('.aic-slide')))`), PAGE_OF);
  assert.equal(await main(`[...document.scripts].filter((s) => !s.type).length`), 5);
  assert.equal(await index(), 0);
  assert.equal(await main(`window.aicDeck.count`), 5);
  assert.deepEqual(await main(`[...document.querySelectorAll('.aic-slide')].map((s) => s.hidden)`), [false, true, true, true, true]);
  assert.ok(Math.abs((await scale()) - 0.625) < 1e-6, `--aic-scale ${await scale()}`);
  // 숨은 페이지의 부분은 크기가 없어 아직 높이를 정하지 않았다
  assert.deepEqual(await main(`[1, 4].map((i) => [document.querySelectorAll('[data-aic-part]')[i].querySelector('[data-aic-stage]').clientWidth, document.querySelectorAll('[data-aic-part]')[i].style.getPropertyValue('--aic-h')])`), [[0, ''], [0, '']]);
  assert.equal(await main(`document.querySelector('.aic-slide:not([hidden]) h1').textContent`), 'Field deck');
  // 화면을 넣은 발표 자료의 무대는 data-aic-grow 를 가져 넣은 화면이 표시를 채운다
  assert.equal(await main(`document.querySelectorAll('[data-aic-grow]').length === 1 && document.querySelector('.aic-stage').hasAttribute('data-aic-grow')`), true);
  await shot('slides-1-open.png');
});

await step('첫 페이지의 PNG: 처음부터 보이는 부분이 표시의 크기(1600×540)를 채우고, 작은 그림(240×160)을 키워 무대의 높이를 채우며, 작업의 파일이 합쳐져 그 빛깔이 보이고, 확대도 된다', async () => {
  const b = await partBox(0);
  assert.deepEqual([b.ow, b.oh], [1598, 538], '표시 1600×540 안에 테두리 1 픽셀씩을 뺀 무대');
  assert.ok(b.inside, '부분이 페이지 안에 있다');
  assert.ok(Math.abs(b.w - 1598 * 0.625) < 1, `화면에서는 0.625 배: ${b.w}`);
  const k0 = scaleOf(await partView(0));
  assert.ok(Math.abs(k0 - 538 / 160) < 1e-3, `맞춘 배율은 1 배가 아니라 무대의 높이에 맞춘 ${538 / 160}: ${k0}`);
  const img = await main(`(() => { const i = ${partQ(0)}.querySelector('img'); const r = i.getBoundingClientRect(); return { complete: i.complete, natural: i.naturalWidth, x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
  assert.equal(img.complete, true);
  assert.ok(img.natural > 0, '그림이 읽혔다');
  const [r, g, bl] = pixelAt(await shot('slides-2-photo.png'), Math.round(img.x + img.w / 2), Math.round(img.y + img.h / 2));
  assert.ok(Math.abs(r - PHOTO[0]) <= 3 && Math.abs(g - PHOTO[1]) <= 3 && Math.abs(bl - PHOTO[2]) <= 3, `그림 가운데의 빛깔 ${[r, g, bl]} 가 파일의 ${PHOTO.slice(0, 3)} 이다`);
  const v0 = await partView(0);
  await partButton(0, 'zoom-in');
  assert.ok(scaleOf(await partView(0)) > scaleOf(v0), '확대');
  assert.equal(await index(), 0, '부분의 버튼은 페이지를 넘기지 않는다');
  await partButton(0, 'fit');
  assert.equal(await partView(0), v0);
});

let mapFit = null;
await step('오른쪽 화살표로 2쪽에 가면 숨어서 켜진 마인드맵이 그 자리에서 표시의 크기(1680×840)에 맞춰지고, 작은 마인드맵을 1 배보다 키워 무대를 채운다(맞춤 버튼의 결과와 같다)', async () => {
  await press('ArrowRight');
  assert.equal(await index(), 1);
  const shown = await partView(1);
  const b = await partBox(1);
  assert.deepEqual([b.ow, b.oh, b.partH], [1678, 838, 840], '표시의 높이를 채운다');
  assert.ok(b.inside, '부분이 페이지 안에 있다');
  assert.ok(Math.abs(b.w - 1678 * 0.625) < 1 && Math.abs(b.h - 838 * 0.625) < 1, `화면에서는 0.625 배: ${b.w}×${b.h}`);
  // 키워 채우기: viewBox 의 너비가 무대보다 좁으면 1 배보다 크게 그린 것이다. 노드의 네모(rx 가 있다. 배경의 흰 네모는 없다)를 모두 감싼 네모가 무대의 너비나 높이를 거의 채운다
  const k = 1678 / Number(shown.split(' ')[2]);
  assert.ok(k > 1.2, `마인드맵을 1 배보다 키워 그린다: ${k} (viewBox ${shown})`);
  const fill = await main(`(() => { const s = ${partQ(1)}.querySelector('[data-aic-stage]').getBoundingClientRect(); const rs = [...${partQ(1)}.querySelectorAll('[data-aic-stage] rect[rx]')].map((r) => r.getBoundingClientRect()); const w = Math.max(...rs.map((r) => r.right)) - Math.min(...rs.map((r) => r.left)); const h = Math.max(...rs.map((r) => r.bottom)) - Math.min(...rs.map((r) => r.top)); return { w: w / s.width, h: h / s.height }; })()`);
  assert.ok(Math.max(fill.w, fill.h) > 0.8 && fill.w <= 1.01 && fill.h <= 1.01, `노드가 무대를 채운다: ${JSON.stringify(fill)}`);
  results.push(`알림: 2쪽 마인드맵의 맞춘 배율 ${k.toFixed(3)}, 노드가 차지한 무대의 너비 ${(fill.w * 100).toFixed(1)}%, 높이 ${(fill.h * 100).toFixed(1)}%`);
  assert.notEqual(b.aicH, '', '보일 때 멈춘 그림의 높이를 정했다');
  await partButton(1, 'fit');
  mapFit = await partView(1);
  assert.equal(shown, mapFit, '보일 때 맞춘 것이 맞춤 버튼의 결과와 같다');
  await shot('slides-3-mindmap.png');
});

await step('마인드맵(줄어든 페이지): 누른 뒤의 휠은 커서 아래 점을 두고 확대하고, 끌면 잡은 점이 손을 따라가며, 둘 다 페이지를 넘기지 않는다', async () => {
  const b = await partBox(1);
  await clickAt({ x: b.x + 12, y: b.y + b.h - 12 });
  assert.equal(await index(), 1, '부분 안의 누르기는 페이지를 넘기지 않는다');
  const cursor = { x: b.x + b.w * 0.3, y: b.y + b.h * 0.4 };
  const before = await pointUnder(1, cursor.x, cursor.y);
  await wheelAt(cursor, -300);
  assert.notEqual(await partView(1), mapFit, '휠 확대');
  near(await pointUnder(1, cursor.x, cursor.y), before, '커서 아래 점');
  await shot('slides-4-mindmap-zoom.png');
  const from = { x: b.x + b.w * 0.5, y: b.y + b.h * 0.5 };
  const grabbed = await pointUnder(1, from.x, from.y);
  await dragBy(from, 90, 40);
  near(await pointUnder(1, from.x + 90, from.y + 40), grabbed, '잡은 점이 손을 따라간다');
  assert.equal(await index(), 1, '끌기는 페이지를 넘기지 않는다');
  await partButton(1, 'fit');
  assert.equal(await partView(1), mapFit, '맞춤');
});

await step('마인드맵: 가지를 누르면 접히고, 초점이 간 노드의 Space 도 접는다. 어느 것도 페이지를 넘기지 않는다', async () => {
  const nodeAt = (title) => main(`(() => { const g = [...${partQ(1)}.querySelectorAll('[data-node]')].find((x) => x.textContent.includes('${title}')); const r = g.querySelector('rect').getBoundingClientRect(); return { id: g.getAttribute('data-node'), x: r.left + r.width / 2, y: r.top + r.height / 2, expanded: g.getAttribute('aria-expanded') }; })()`);
  const people = await nodeAt('People');
  assert.equal(people.expanded, 'true');
  const before = await main(`${partQ(1)}.querySelectorAll('[data-aic-stage] rect').length`);
  await clickAt(people);
  assert.equal(await main(`${partQ(1)}.querySelector('[data-node="${people.id}"]').getAttribute('aria-expanded')`), 'false', '접혔다');
  assert.equal(await main(`${partQ(1)}.querySelectorAll('[data-aic-stage] rect').length`), before - 2, 'People 아래 둘이 숨는다');
  assert.equal(await index(), 1, '노드를 누르는 것은 페이지를 넘기지 않는다');
  const places = await nodeAt('Places');
  await main(`${partQ(1)}.querySelector('[data-node="${places.id}"]').focus()`);
  await press(' ');
  assert.equal(await main(`${partQ(1)}.querySelector('[data-node="${places.id}"]').getAttribute('aria-expanded')`), 'false', 'Space 로 접혔다');
  assert.equal(await index(), 1, '부분이 받은 Space 는 페이지를 넘기지 않는다');
  await shot('slides-5-mindmap-fold.png');
});

await step('이동 줄의 다음 버튼으로 3쪽에 간다. 효과음의 Play 는 AudioContext 하나를 만들어 소리를 시작하고 페이지를 넘기지 않는다', async () => {
  await navButton('aic-next');
  assert.equal(await index(), 2);
  const b = await partBox(2);
  assert.ok(b.inside && b.w > 0 && b.h > 0, JSON.stringify(b));
  await main(`(() => {
    const w = window.__audio = { made: 0, started: 0 };
    const A = window.AudioContext;
    window.AudioContext = class extends A { constructor(...a) { super(...a); w.made += 1; w.context = this; } };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...a) { w.started += 1; return start.apply(this, a); };
  })()`);
  const p = await main(`(() => { const b = ${partQ(2)}.querySelector('button[data-i="0"]'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await clickAt(p);
  const w = await waitFor(async () => { const x = await main('({ made: window.__audio.made, started: window.__audio.started, state: window.__audio.context && window.__audio.context.state })'); return x.started === 1 ? x : null; }, '재생 시작');
  assert.deepEqual([w.made, w.started, w.state], [1, 1, 'running']);
  const t0 = await main('window.__audio.context.currentTime');
  await sleep(300);
  assert.ok((await main('window.__audio.context.currentTime')) > t0, 'AudioContext 의 시간이 흐른다');
  assert.equal(await index(), 2, 'Play 는 페이지를 넘기지 않는다');
  await shot('slides-6-sfx.png');
});

await step('초점이 부분 안(Play 버튼)에 있어도 오른쪽 화살표는 4쪽으로 넘긴다. 애니메이션은 표시(1680×840)를 채우게 키워 가운데에 그려지고, 너비만 주면 그 너비에 맞춘 높이를 얻으며, 움직이고, 누르면 멈추며 다시 누르면 잇는다', async () => {
  assert.equal(await main(`${partQ(2)}.contains(document.activeElement)`), true, '초점이 효과음 부분 안에 있다');
  await press('ArrowRight');
  assert.equal(await index(), 3);
  const states = () => main(`[...new Set(${partQ(3)}.querySelector('svg').getAnimations({ subtree: true }).map((a) => a.playState))]`);
  assert.deepEqual(await states(), ['running']);
  // 애니메이션 부분은 보기(htmlViewZoom)가 없고, 키워 채우는 무대(data-aic-grow) 안에서는 CSS 가 svg 를 부분에 채운다. 그림(200×120)은
  // viewBox 의 가로세로 비를 지켜 가운데에 그려진다. drawn 의 값은 페이지 안의 픽셀이다(화면의 픽셀을 페이지 배율로 나눈다)
  const drawn = () => main(`(() => { const s = ${partQ(3)}.querySelector('[data-aic-stage] svg'); const r = s.getBoundingClientRect(); const [x, y, w, h] = s.getAttribute('viewBox').split(' ').map(Number); const m = s.getScreenCTM(); const k = r.width / s.clientWidth; return { svgW: s.clientWidth, svgH: s.clientHeight, scale: m.a / k, left: (m.e + x * m.a - r.left) / k, top: (m.f + y * m.d - r.top) / k, cw: w, ch: h, partW: ${partQ(3)}.offsetWidth, partH: ${partQ(3)}.offsetHeight }; })()`);
  const fits = (d, what) => {
    assert.ok(Math.abs(d.scale - Math.min(d.svgW / d.cw, d.svgH / d.ch)) < 1e-3, `${what}: 그림을 svg 에 맞춘 배율: ${JSON.stringify(d)}`);
    assert.ok(Math.abs(d.left - (d.svgW - d.cw * d.scale) / 2) < 1 && Math.abs(d.top - (d.svgH - d.ch * d.scale) / 2) < 1, `${what}: 가운데: ${JSON.stringify(d)}`);
  };
  const b = await partBox(3);
  assert.ok(b.inside, '부분이 페이지 안에 있다');
  const big = await drawn();
  assert.deepEqual([big.partW, big.partH, big.svgW, big.svgH, big.cw, big.ch], [1680, 840, 1680, 840, 200, 120], '부분과 svg 가 표시를 채운다');
  fits(big, '1680×840');
  assert.ok(Math.abs(big.scale - 7) < 1e-3, `200×120 을 1680×840 에 맞추면 7 배(1 배보다 크다): ${big.scale}`);
  results.push(`알림: 4쪽 애니메이션의 그린 배율 ${big.scale.toFixed(3)}, 가운데에 놓느라 왼쪽에 남긴 곳 ${big.left.toFixed(1)} 픽셀`);
  // 너비만 준 표시: 그 너비(1680)에 맞춘 그림의 높이(1008)를 얻는다. 확인한 뒤 높이를 돌려놓는다
  await main(`${partQ(3)}.parentElement.style.height = ''`);
  const wide = await drawn();
  assert.deepEqual([wide.partW, wide.partH, wide.svgW, wide.svgH], [1680, 1008, 1680, 1008], `너비만 준 표시: ${JSON.stringify(wide)}`);
  fits(wide, '너비만');
  await main(`${partQ(3)}.parentElement.style.height = '840px'`);
  assert.deepEqual([(await drawn()).svgH, (await drawn()).partH], [840, 840], '높이를 돌려놓음');
  const svg = await main(`(() => { const r = ${partQ(3)}.querySelector('[data-aic-stage] svg').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width }; })()`);
  await clickAt(svg);
  assert.equal(await main(`${partQ(3)}.querySelector('svg').classList.contains('paused')`), true);
  assert.deepEqual(await states(), ['paused']);
  assert.equal(await index(), 3, '그림을 누르는 것은 페이지를 넘기지 않는다');
  await shot('slides-7-animation-paused.png');
  await clickAt(svg);
  assert.deepEqual(await states(), ['running']);
});

let flowFit = null;
await step('다음 버튼으로 5쪽에 가면 너비만 준 표시의 순서도가 그 너비에 맞춘 그림의 높이를 쓰고, 너비를 채우게 맞춰진다. 누른 뒤의 휠은 커서 아래 점을 두고, + 는 1.25 배다', async () => {
  await navButton('aic-next');
  assert.equal(await index(), 4);
  const shown = await partView(4);
  const b = await partBox(4);
  assert.ok(b.inside, '부분이 페이지 안에 있다');
  assert.equal(b.ow, FLOW_W - 2, '표시의 너비 안에 테두리 1 픽셀씩을 뺀 무대');
  const h = Number(/^(\d+)px$/.exec(b.aicH)?.[1]);
  const pic = await main(`(() => { const i = ${partQ(4)}.querySelector('img'); return { w: Number(i.getAttribute('width')), h: Number(i.getAttribute('height')) }; })()`);
  assert.equal(h, Math.round((b.ow * pic.h) / pic.w), `처음 높이는 무대의 너비 ${b.ow} 에 맞춘 그림(${pic.w}×${pic.h})의 높이다: ${b.aicH}`);
  assert.equal(b.oh, Math.max(200, Math.min(1080, h)), '무대의 높이는 그 높이(200 과 1080 사이)다');
  assert.ok(Math.abs(scaleOf(shown) * pic.w - b.ow) < 2, `그림이 무대의 너비를 채운다: ${shown}`);
  results.push(`알림: 5쪽 순서도 그림 ${pic.w}×${pic.h}, 무대 ${b.ow}×${b.oh}, 맞춘 배율 ${scaleOf(shown).toFixed(3)}`);
  assert.equal(b.partH, b.oh + 2, '부분은 무대와 위아래 테두리 1 픽셀씩');
  await partButton(4, 'fit');
  flowFit = await partView(4);
  assert.equal(shown, flowFit, '보일 때 맞춘 것이 맞춤 버튼의 결과와 같다');
  await clickAt({ x: b.x + 12, y: b.y + b.h - 12 });
  assert.equal(await index(), 4);
  const cursor = { x: b.x + b.w * 0.6, y: b.y + b.h * 0.35 };
  const before = await pointUnder(4, cursor.x, cursor.y);
  await wheelAt(cursor, -300);
  const k1 = scaleOf(await partView(4));
  assert.ok(k1 > scaleOf(flowFit), `휠 확대: ${flowFit} 에서 ${await partView(4)}`);
  near(await pointUnder(4, cursor.x, cursor.y), before, '커서 아래 점');
  await partButton(4, 'zoom-in');
  assert.ok(Math.abs(scaleOf(await partView(4)) - k1 * 1.25) < 1e-3, '+ 는 1.25 배');
  await shot('slides-8-flow-zoom.png');
  await partButton(4, 'fit');
  assert.equal(await partView(4), flowFit);
  assert.equal(await index(), 4, '부분의 버튼은 페이지를 넘기지 않는다');
});

await step('키와 이동 줄: Home 은 1쪽, End 는 5쪽, 이전 버튼은 한 쪽 앞, 왼쪽 화살표도 한 쪽 앞이다', async () => {
  await press('Home');
  assert.equal(await index(), 0);
  await press('End');
  assert.equal(await index(), 4);
  await navButton('aic-prev');
  assert.equal(await index(), 3);
  await press('ArrowLeft');
  assert.equal(await index(), 2);
  // 페이지 밖(부분이 아닌 곳)을 누르면 이전처럼 다음 페이지다
  const h = await main(`(() => { const r = document.querySelector('.aic-slide:not([hidden]) h2').getBoundingClientRect(); return { x: r.left + 4, y: r.top + r.height / 2 }; })()`);
  await clickAt(h);
  assert.equal(await index(), 3, '부분 밖을 누르면 다음 페이지');
});

await step('전체 화면 버튼: 되면 전체 화면이 되고 부분의 크기는 그대로이며, 다시 누르면 끝난다(헤드리스에서 되지 않으면 알림으로 남긴다)', async () => {
  const enabled = await main('document.fullscreenEnabled');
  const visible = await main(`!document.querySelector('.aic-slide:not([hidden]) .aic-fs').hidden`);
  assert.equal(visible, enabled, '전체 화면을 쓸 수 있을 때만 버튼이 보인다');
  if (!enabled) {
    results.push('알림: 이 헤드리스 브라우저는 document.fullscreenEnabled 가 false 라 전체 화면을 확인하지 못했다');
    return;
  }
  const before = await partBox(3);
  await navButton('aic-fs');
  const on = await waitFor(() => main('!!document.fullscreenElement'), '전체 화면', 3000).catch(() => false);
  if (!on) {
    results.push('알림: 전체 화면 버튼을 눌렀지만 이 헤드리스 브라우저는 전체 화면이 되지 않았다(requestFullscreen 이 거절됨). 전체 화면은 확인하지 못했다');
    return;
  }
  await sleep(300);
  const after = await partBox(3);
  assert.deepEqual([after.ow, after.oh], [before.ow, before.oh], '부분의 페이지 안 크기는 그대로다');
  results.push(`알림: 전체 화면 동안 창 ${await main('innerWidth')}×${await main('innerHeight')}, 페이지 배율 ${await scale()}`);
  await shot('slides-9-fullscreen.png');
  await navButton('aic-fs');
  await waitFor(() => main('!document.fullscreenElement'), '전체 화면 끝', 3000);
});

await step('창 크기를 1600×900 으로 바꾸면 페이지 배율이 0.8333 이 되고, 2쪽의 마인드맵은 크기가 그대로이며 휠은 여전히 커서 아래 점을 둔다', async () => {
  W = 1600;
  H = 900;
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await waitFor(async () => Math.abs((await scale()) - 900 / 1080) < 1e-6, '배율 0.8333');
  await press('Home');
  await press('ArrowRight');
  assert.equal(await index(), 1);
  const b = await partBox(1);
  assert.deepEqual([b.ow, b.oh], [1678, 838]);
  assert.ok(Math.abs(b.w - 1678 * (900 / 1080)) < 1, `화면에서는 0.8333 배: ${b.w}`);
  await clickAt({ x: b.x + 12, y: b.y + b.h - 12 });
  const cursor = { x: b.x + b.w * 0.7, y: b.y + b.h * 0.6 };
  const before = await pointUnder(1, cursor.x, cursor.y);
  await wheelAt(cursor, -300);
  near(await pointUnder(1, cursor.x, cursor.y), before, '커서 아래 점');
  assert.equal(await index(), 1);
  await shot('slides-10-resized.png');
});

await step('파일을 연 뒤 요청은 파일과 그 안의 data: 주소뿐이고, CSP 가 막은 것도 콘솔 오류도 없다', async () => {
  const other = requests.filter((u) => u !== fileUrl && !u.startsWith('data:') && !u.startsWith(`${fileUrl}#`));
  assert.deepEqual(other, [], `파일 밖의 요청: ${other.join(', ')}`);
  results.push(`알림: 파일을 연 뒤 브라우저가 낸 요청 ${requests.length}개(파일 ${requests.filter((u) => u.startsWith(fileUrl)).length}개, data: 주소 ${requests.filter((u) => u.startsWith('data:')).length}개)`);
  assert.deepEqual(await violations(), [], 'CSP 위반');
  assert.deepEqual(problems.slice(problemsBefore), []);
});

for (const r of results) console.log(r);
if (saved.length) console.log(`화면 사진과 파일:\n${saved.join('\n')}`);
if (problems.length) { console.log(`브라우저 오류 ${problems.length}개:\n${problems.join('\n')}`); process.exitCode = 1; }
// Windows 에서 kill 만으로는 브라우저가 남아 다음 실행이 같은 포트의 옛 브라우저에 붙는다. 먼저 브라우저에게 끄라고 한다
await Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]);
ws.close();
browser.kill();
await ai.close();
await server.close();
await storage.close();
stopPngRenderer();
await sleep(300);
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch {}
process.exit(process.exitCode ?? 0);
