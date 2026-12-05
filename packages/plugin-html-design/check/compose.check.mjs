// 다른 화면을 넣은 HTML 파일(032 30절 15번, docs/ko/plugins/html-design.md 17절)을 실제 코어로 저장하고, 내려받은 파일을 디스크에서 실제
// 브라우저로 열어 본다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-html-design/check/compose.check.mjs
// 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다. 포트는 AIC_PORT, 기본 4466, 브라우저 조종은 그 다음 번호).
// 작업은 AI 가 MCP 로 만든다. html 디자인의 쪽 하나에 마인드맵, 효과음, 애니메이션, 순서도, 작업의 파일을 쓰는 PNG 를 넣고 save_output 으로
// 저장한 뒤, 사람의 키로 HTTP 로 내려받아 file:// 로 연다. Edge 나 Chrome 이 필요하다(AIC_BROWSER). 화면 사진과 파일은 AIC_SHOTS 의 폴더에 남긴다.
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
const PORT = Number(process.env.AIC_PORT ?? 4466);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-compose-check-'));
const shots = process.env.AIC_SHOTS ?? null;
if (shots) fs.mkdirSync(shots, { recursive: true });

const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find((p) => fs.existsSync(p));
if (!browserPath) { console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다'); process.exit(2); }

// ---- 코어 ----
const runner = await PluginRunner.create();
const loaded = ['html-design', 'mindmap', 'sfx', 'animation', 'flowchart', 'png'].map((name) => runner.load(path.join(packages, `plugin-${name}`)));
const plugins = new Map(loaded.map((p) => [p.manifest.id, p]));
const storage = await openStorage('sqlite::memory:');
const auth = new Auth(storage);
await auth.ensureDefaults();
const aiKey = await auth.issue(AI_ID);
const humanKey = await auth.issue(HUMAN_ID);
const engine = new Engine(storage, runner, plugins);
const server = await startCoreServer({ engine, auth, plugins, port: PORT, language: 'en' });
const ai = new Client({ name: 'compose-check', version: '1.0' });
await ai.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
const call = async (tool, args) => JSON.parse((await ai.callTool({ name: tool, arguments: args })).content[0].text);
const api = async (p, body) =>
  (await fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })).json();
let n = 0;
const rid = () => `compose-check-${(n += 1)}`;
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
const TITLE = 'Field report </script><script>alert(1)</script>';
const made = await choose(server.url, humanKey, await call('create_document', { title: 'Compose check', plugin: 'aic.html-design' }));
assert.equal(made.ok, true, JSON.stringify(made));
const doc = made.documentId;
const page = made.instance;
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
const filler = (k) => `<p>${'This paragraph sits between the screens so the page is longer than the window. '.repeat(k)}</p>`;
const HTML = [
  `<header><h1>Field report</h1>${filler(4)}</header>`,
  `<section><h2>Plan</h2><div data-aic-screen="${map}"></div>${filler(6)}</section>`,
  `<section><h2>Sounds</h2><div data-aic-screen="${sounds}"></div></section>`,
  `<section><h2>Ball</h2><div data-aic-screen="${moving}"></div>${filler(6)}</section>`,
  `<section><h2>Flow</h2><div data-aic-screen="${flow}"></div>${filler(6)}</section>`,
  `<section><h2>Photo</h2><div data-aic-screen="${photo}"></div>${filler(10)}</section>`,
].join('\n');
await apply(doc, page, [{ op: 'page.write', input: { html: HTML, title: TITLE, lang: 'en', css: 'body{margin:0 auto;max-width:960px;padding:0 16px;font-family:system-ui,sans-serif;line-height:1.6}' } }]);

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
const W = 1200;
const H = 800;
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
const mouse = (type, p) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
async function clickAt(q) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, buttons: 0 }); await mouse('mousePressed', q); await mouse('mouseReleased', q); await sleep(200); }
async function wheelAt(p, deltaY, modifiers = 0) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, buttons: 0 });
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p.x, y: p.y, deltaX: 0, deltaY, modifiers });
  await sleep(400);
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

// 부분은 쪽의 순서대로 0 마인드맵, 1 효과음, 2 애니메이션, 3 순서도(그림), 4 PNG(그림)다
const PARTS = ['aic.mindmap', 'aic.sfx', 'aic.animation', 'aic.picture', 'aic.picture'];
const partQ = (i) => `document.querySelectorAll('[data-aic-part]')[${i}]`;
/** i 번째 부분을 창 가운데로 내리고 그 자리를 돌려준다. */
const partBox = (i) => main(`(() => { const p = ${partQ(i)}; p.scrollIntoView({ block: 'center' }); const r = p.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; })()`);
/** i 번째 부분이 보는 곳. svg 는 viewBox, 그림은 img 의 transform 이다. */
const partView = (i) => main(`(() => { const s = ${partQ(i)}.querySelector('[data-aic-stage]'); const svg = s.querySelector('svg'); return svg ? svg.getAttribute('viewBox') : s.querySelector('img').style.transform; })()`);
const partButton = async (i, act) => {
  const p = await main(`(() => { const r = ${partQ(i)}.querySelector('[data-aic-act="${act}"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await clickAt(p);
};
const scaleOf = (transform) => Number(/scale\(([\d.e+-]+)\)/.exec(transform)?.[1]);
const scrollY = () => main('scrollY');
/** 화면 사진(8비트 RGB 나 RGBA, 비월 없음 PNG)의 (x, y) 빛깔 [r, g, b]. 브라우저의 사진은 RGB 라 시험의 decodePng(RGBA 만)를 쓰지 못한다. */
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
await step('AI 가 save_output(format html)으로 쪽을 저장하고, 사람의 키로 GET .../outputs/<id>/file 로 받는다', async () => {
  const out = await call('save_output', { document: doc, instance: page, format: 'html' });
  assert.equal(out.ok, true, JSON.stringify(out));
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${out.output}/file`, { headers: { authorization: `Bearer ${humanKey}` } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
  fileText = await res.text();
  assert.equal([...fileText.matchAll(/<script>/g)].length, 4, '고정 스크립트는 마인드맵, 효과음, 애니메이션, 그림의 넷');
  filePath = path.join(tmp, 'compose.html');
  fs.writeFileSync(filePath, fileText);
  if (shots) { fs.writeFileSync(path.join(shots, 'compose.html'), fileText); saved.push(path.join(shots, 'compose.html')); }
  results.push(`알림: 저장한 글 ${out.bytes} 바이트, 파일을 합쳐 내려받은 파일 ${Buffer.byteLength(fileText)} 바이트`);
});

// ---- 디스크의 파일을 연다 ----
const fileUrl = filePath ? pathToFileURL(filePath).href : null;
let problemsBefore = 0;
await step('파일을 file:// 로 열면 다섯 부분이 모두 켜지고, 제목은 바꿔 적은 글자로 보인다', async () => {
  assert.ok(fileUrl, '받은 파일이 있어야 한다');
  problemsBefore = problems.length;
  requests.length = 0;
  await send('Page.navigate', { url: fileUrl });
  await waitFor(() => main(`document.readyState === 'complete' && document.querySelectorAll('[data-aic-part][data-aic-started]').length === 5`), '다섯 부분이 켜짐');
  await sleep(500);
  assert.equal(await main('document.title'), TITLE);
  assert.deepEqual(await main(`[...document.querySelectorAll('[data-aic-part]')].map((p) => p.getAttribute('data-aic-part'))`), PARTS);
  assert.equal(await main(`[...document.scripts].filter((s) => !s.type).length`), 4);
  assert.deepEqual(await main(`[...document.querySelectorAll('[data-aic-part]')].map((p) => p.classList.contains('aic-live'))`), [true, false, false, true, true], '확대하는 부분(마인드맵과 그림)은 보기가 켜졌다');
  assert.equal(await main(`document.querySelector('h1').textContent`), 'Field report');
  await shot('compose-1-open.png');
});

await step('쪽은 창보다 길어 휠로 내려가고, 누르기 전의 마인드맵 위 휠도 문서를 내린다', async () => {
  assert.ok((await main('document.documentElement.scrollHeight')) > H * 2, '쪽이 창보다 길다');
  await main('scrollTo(0, 0)');
  await wheelAt({ x: 40, y: 300 }, 400);
  assert.ok((await scrollY()) > 0, '글 위의 휠은 문서를 내린다');
  const b = await partBox(0);
  const v0 = await partView(0);
  const y = await scrollY();
  await wheelAt({ x: b.cx, y: b.cy }, 200);
  assert.ok((await scrollY()) > y, '누르기 전의 부분 위 휠은 문서를 내린다');
  assert.equal(await partView(0), v0, '누르기 전에는 확대하지 않는다');
});

await step('마인드맵: 누른 뒤의 휠로 확대하고, 가지를 누르면 그 아래가 접힌다', async () => {
  const b = await partBox(0);
  const v0 = await partView(0);
  await clickAt({ x: b.x + 12, y: b.y + b.h - 12 });
  await wheelAt({ x: b.cx, y: b.cy }, -300);
  assert.notEqual(await partView(0), v0, '휠 확대');
  await shot('compose-2-mindmap-zoom.png');
  await partButton(0, 'fit');
  assert.equal(await partView(0), v0, '맞춤');
  const node = await main(`(() => { const g = [...${partQ(0)}.querySelectorAll('[data-node]')].find((x) => x.textContent.includes('People')); const r = g.querySelector('rect').getBoundingClientRect(); return { id: g.getAttribute('data-node'), x: r.left + r.width / 2, y: r.top + r.height / 2, expanded: g.getAttribute('aria-expanded') }; })()`);
  assert.equal(node.expanded, 'true');
  const before = await main(`${partQ(0)}.querySelectorAll('[data-aic-stage] rect').length`);
  await clickAt(node);
  assert.equal(await main(`${partQ(0)}.querySelector('[data-node="${node.id}"]').getAttribute('aria-expanded')`), 'false', '접혔다');
  assert.equal(await main(`${partQ(0)}.querySelectorAll('[data-aic-stage] rect').length`), before - 2, 'People 아래 둘이 숨는다');
  await shot('compose-3-mindmap-fold.png');
});

await step('효과음: Play 를 누르면 고정 스크립트가 AudioContext 하나를 만들고 소리를 시작한다', async () => {
  await main(`(() => {
    const w = window.__audio = { made: 0, started: 0 };
    const A = window.AudioContext;
    window.AudioContext = class extends A { constructor(...a) { super(...a); w.made += 1; w.context = this; } };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...a) { w.started += 1; return start.apply(this, a); };
  })()`);
  await partBox(1);
  const p = await main(`(() => { const b = ${partQ(1)}.querySelector('button[data-i="0"]'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await clickAt(p);
  const w = await waitFor(async () => { const x = await main('({ made: window.__audio.made, started: window.__audio.started, state: window.__audio.context && window.__audio.context.state })'); return x.started === 1 ? x : null; }, '재생 시작');
  assert.deepEqual([w.made, w.started, w.state], [1, 1, 'running']);
  const t0 = await main('window.__audio.context.currentTime');
  await sleep(300);
  assert.ok((await main('window.__audio.context.currentTime')) > t0, 'AudioContext 의 시간이 흐른다');
  await shot('compose-4-sfx.png');
});

await step('애니메이션: 그림이 움직이고, 누르면 paused 가 붙어 멈추며 다시 누르면 이어진다', async () => {
  const b = await partBox(2);
  // html 디자인의 쪽에는 키워 채우는 표시(data-aic-grow)가 없어 그림은 전처럼 제 크기(200×120)다(발표 자료만 키운다)
  assert.deepEqual(await main(`[document.querySelectorAll('[data-aic-grow]').length, ${partQ(2)}.querySelector('[data-aic-stage] svg').clientWidth, ${partQ(2)}.querySelector('[data-aic-stage] svg').clientHeight]`), [0, 200, 120]);
  const states = () => main(`[...new Set(${partQ(2)}.querySelector('svg').getAnimations({ subtree: true }).map((a) => a.playState))]`);
  assert.deepEqual(await states(), ['running']);
  const svg = await main(`(() => { const r = ${partQ(2)}.querySelector('[data-aic-stage] svg').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await clickAt(svg);
  assert.equal(await main(`${partQ(2)}.querySelector('svg').classList.contains('paused')`), true);
  assert.deepEqual(await states(), ['paused']);
  await shot('compose-5-animation-paused.png');
  await clickAt(svg);
  assert.deepEqual(await states(), ['running']);
  assert.ok(b.h > 0);
});

await step('그림 부분(순서도): 누른 뒤의 휠과 + 로 확대하고, 맞춤으로 돌아간다', async () => {
  const b = await partBox(3);
  const v0 = await partView(3);
  await clickAt({ x: b.x + 12, y: b.y + b.h - 12 });
  const y = await scrollY();
  await wheelAt({ x: b.cx, y: b.cy }, -300);
  const k1 = scaleOf(await partView(3));
  assert.ok(k1 > scaleOf(v0), `휠 확대: ${v0} 에서 ${await partView(3)}`);
  assert.equal(await scrollY(), y, '누른 뒤의 휠은 문서를 내리지 않는다');
  await partButton(3, 'zoom-in');
  assert.ok(Math.abs(scaleOf(await partView(3)) - k1 * 1.25) < 1e-3, '+ 는 1.25 배');
  await shot('compose-6-flow-zoom.png');
  await partButton(3, 'fit');
  assert.equal(await partView(3), v0);
});

await step('그림 부분(PNG): 작업의 파일이 합쳐져 그 빛깔이 화면에 보이고, 확대도 된다', async () => {
  await partBox(4);
  await sleep(300);
  const img = await main(`(() => { const i = ${partQ(4)}.querySelector('img'); const r = i.getBoundingClientRect(); return { complete: i.complete, natural: i.naturalWidth, x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
  assert.equal(img.complete, true);
  assert.ok(img.natural > 0, '그림이 읽혔다');
  const [r, g, b] = pixelAt(await shot('compose-7-photo.png'), Math.round(img.x + img.w / 2), Math.round(img.y + img.h / 2));
  assert.ok(Math.abs(r - PHOTO[0]) <= 3 && Math.abs(g - PHOTO[1]) <= 3 && Math.abs(b - PHOTO[2]) <= 3, `그림 가운데의 빛깔 ${[r, g, b]} 가 파일의 ${PHOTO.slice(0, 3)} 이다`);
  const v0 = await partView(4);
  await partButton(4, 'zoom-in');
  assert.ok(scaleOf(await partView(4)) > scaleOf(v0), '확대');
  await partButton(4, 'fit');
  assert.equal(await partView(4), v0);
});

await step('파일을 연 뒤 요청은 파일과 그 안의 data: 주소뿐이고, CSP 가 막은 것도 콘솔 오류도 없다', async () => {
  const other = requests.filter((u) => u !== fileUrl && !u.startsWith('data:'));
  assert.deepEqual(other, [], `파일 밖의 요청: ${other.join(', ')}`);
  results.push(`알림: 파일을 연 뒤 브라우저가 낸 요청 ${requests.length}개(파일 1개, data: 주소 ${requests.filter((u) => u.startsWith('data:')).length}개)`);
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
