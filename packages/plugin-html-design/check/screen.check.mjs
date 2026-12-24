// HTML 디자인 화면을 실제 브라우저에서 끝까지 눌러 본다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-html-design/check/screen.check.mjs
// 코어의 실제 Engine 과 Reads 로 작업을 만들고, 호스트 대신 작은 서버와 호스트 흉내 페이지가 플러그인 화면을
// sandbox iframe(allow-scripts)과 server.ts 의 PLUGIN_CSP 그대로 띄운다. 선택 보내기, 다시 잰 값, 저장은 아직 코어에
// 없으므로 html-design.md 8절의 계약대로 이 스크립트가 받는다. 4320 서버와 data/ 는 쓰지 않는다.
// Edge 나 Chrome 이 필요하다(AIC_BROWSER). 화면 사진을 남기려면 AIC_SHOTS 에 폴더를 적는다.
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { pluginSnapshot } from '../../core/src/index.ts';
import { htmlDesign, pluginDir } from '../src/load.ts';

const PORT = Number(process.env.AIC_PORT ?? 4441);
const DEBUG = PORT + 1;
const here = path.dirname(fileURLToPath(import.meta.url));
const serverTs = fs.readFileSync(path.resolve(here, '../../core/src/host/server.ts'), 'utf8');
const PLUGIN_CSP = /const PLUGIN_CSP = "([^"]*)"/.exec(serverTs)[1];
const HOST_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-html-design-'));
const shots = process.env.AIC_SHOTS ?? null;

// ---- 코어와 가짜 호스트 ----
const w = await world('sqlite::memory:', [htmlDesign]);
ok(await w.apply(w.human, w.first, [{ op: 'page.write', input: { sample: 'photo-first', reason: '사진이 먼저 눈에 들어와서' } }]));
const calls = [];
const DOT_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const events = [];
const pushes = [];
let tokenSeq = 0;
let savedFile = null;
let screenLanguage = null;
const snapNow = () => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.human.participant)));
const answers = {
  readConcept: async () => ({ ok: true, ...(await w.reads.readConcept(w.human, null, null, { forScreen: true })), renderToken: `t${(tokenSeq += 1)}` }),
  // language 는 처음에 주지 않는다(옛 호스트처럼 영어). 맨 끝 단계에서 'ko' 로 바꿔 다시 연다
  capabilities: async () => ({ edit: true, selection: true, conceptSelection: true, output: ['html'], files: { maxBytes: 1024 ** 3, largeBytes: 10 * 1024 ** 2 }, ...(screenLanguage ? { language: screenLanguage } : {}) }),
  // 작업의 파일(코어 파일 계약). 사람이 고른 것으로 치는 그림 하나와 그 줄인 그림. 원본은 400×300 이고 줄인 그림은 1×1 이다
  pickFile: async () => ({ ok: true, file: { id: 'file-3', kind: 'image', mediaType: 'image/png', bytes: 5200, fileName: 'Site Map.png', large: false, width: 400, height: 300, reduced: 'image' } }),
  readFile: async (p) => (p.file === 'file-3' ? { ok: true, kind: 'image', mediaType: 'image/png', bytes: 5200, fileName: 'Site Map.png', large: false, originalRemoved: false, width: 400, height: 300, reduced: 'image', dataUrl: DOT_PNG } : { ok: false, error: 'TARGET_NOT_FOUND' }),
  applyOperation: async (req) => w.engine.apply(w.human, { requestId: `ui-${Math.random()}`, ...req }),
  shareSelection: async () => ({ ok: true, selection: `sel${calls.filter((c) => c.method === 'shareSelection').length}` }),
  reportMeasurement: async () => ({ ok: true }),
  saveOutput: async (p) => {
    const out = runner.call(htmlDesign, 'renderOutput', [await snapNow(), { format: p.format, revision: p.base }]);
    savedFile = path.join(tmp, out.fileName);
    fs.writeFileSync(savedFile, out.content);
    return { ok: true, artifact: 'a1', fileName: out.fileName };
  },
};
const HOST = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}iframe{display:block;width:1100px;height:1000px;border:0}</style></head><body><iframe id="f" sandbox="allow-scripts" src="/plugin"></iframe><script src="/host.js"></script></body></html>`;
const HOSTJS = `const f = document.getElementById('f');
addEventListener('message', async (e) => {
  if (e.source !== f.contentWindow || !e.data || e.data.aic !== 1) return;
  const d = e.data;
  if (d.event) { fetch('/api/event', { method: 'POST', body: JSON.stringify(d) }); return; }
  const j = await (await fetch('/api/call', { method: 'POST', body: JSON.stringify({ method: d.method, params: d.params }) })).json();
  f.contentWindow.postMessage(j.error ? { aic: 1, id: d.id, error: j.error } : { aic: 1, id: d.id, result: j.result }, '*');
});
setInterval(async () => { for (const m of await (await fetch('/api/push')).json()) f.contentWindow.postMessage(m, '*'); }, 150);`;
const body = (req) => new Promise((r) => { let s = ''; req.on('data', (d) => (s += d)); req.on('end', () => r(s ? JSON.parse(s) : null)); });
const server = http.createServer(async (req, res) => {
  const send = (status, text, type, csp) => { res.writeHead(status, { 'content-type': type, ...(csp ? { 'content-security-policy': csp } : {}) }); res.end(text); };
  try {
    if (req.url === '/') return send(200, HOST, 'text/html; charset=utf-8', HOST_CSP);
    if (req.url === '/host.js') return send(200, HOSTJS, 'text/javascript');
    if (req.url === '/plugin') return send(200, fs.readFileSync(path.join(pluginDir, 'ui/index.html')), 'text/html; charset=utf-8', PLUGIN_CSP);
    if (req.url === '/api/event') { events.push(await body(req)); return send(200, '{}', 'application/json'); }
    if (req.url === '/api/push') return send(200, JSON.stringify(pushes.splice(0)), 'application/json');
    if (req.url === '/api/call') {
      const { method, params } = await body(req);
      calls.push({ method, params });
      if (!answers[method]) return send(200, JSON.stringify({ error: `모르는 호출 ${method}` }), 'application/json');
      return send(200, JSON.stringify({ result: await answers[method](params) }), 'application/json');
    }
    send(404, '', 'text/plain');
  } catch (e) {
    send(200, JSON.stringify({ error: e.message }), 'application/json');
  }
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

// ---- 브라우저 ----
const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find((p) => fs.existsSync(p));
if (!browserPath) { console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다'); process.exit(2); }
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, 'about:blank'], { stdio: 'ignore' });
let list;
for (let i = 0; i < 150; i += 1) { try { list = await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json(); if (list.find((t) => t.type === 'page')) break; } catch {} await sleep(100); }
const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let seq = 0;
const waits = new Map();
const sessions = new Set();
const problems = [];
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const i = (seq += 1);
  waits.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
  ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
});
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) { waits.get(m.id)?.(m); waits.delete(m.id); return; }
  if (m.method === 'Target.attachedToTarget') {
    const s = m.params.sessionId;
    sessions.add(s);
    send('Runtime.enable', {}, s).catch(() => {});
    send('Log.enable', {}, s).catch(() => {});
    send('Page.enable', {}, s).catch(() => {});
    send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false }, s).catch(() => {});
  }
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon/.test(m.params.entry.url ?? '')) problems.push(m.params.entry.text);
};
await send('Runtime.enable');
await send('Page.enable');
await send('Log.enable');
await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 1000, deviceScaleFactor: 1, mobile: false });

async function waitFor(fn, what, ms = 8000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(80);
  }
  throw new Error(`기다리다 끝남: ${what}${last ? ` (${last.message})` : ''}`);
}

/** url 로 고른 frame 안에서 식을 돌린다. 다른 프로세스의 frame 이면 그 세션에서 돈다. 격리된 world 라 DOM 만 본다. */
async function inFrame(match, expression) {
  for (const s of [undefined, ...sessions]) {
    let tree;
    try { tree = await send('Page.getFrameTree', {}, s); } catch { continue; }
    const frames = [];
    const walk = (n, depth) => { frames.push({ ...n.frame, depth }); for (const c of n.childFrames ?? []) walk(c, depth + 1); };
    walk(tree.frameTree, 0);
    for (const f of frames.filter((x) => match(x))) {
      try {
        const { executionContextId } = await send('Page.createIsolatedWorld', { frameId: f.id, worldName: 'check' }, s);
        const r = await send('Runtime.evaluate', { expression, contextId: executionContextId, returnByValue: true, awaitPromise: true }, s);
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value;
      } catch (e) {
        if (/Cannot find|No frame|not found/i.test(e.message)) continue;
        throw e;
      }
    }
  }
  throw new Error('frame 을 찾지 못했다');
}
const isPlugin = (f) => /\/plugin$/.test(f.url);
const isInner = (f) => f.url === 'about:srcdoc';
const plugin = (expr) => inFrame(isPlugin, expr);
const inner = (expr) => inFrame(isInner, expr);
const main = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true })).result.value;

/** 안쪽 문서 좌표를 맨 위 페이지 좌표로 바꾼다. */
async function toPage(p) {
  const f = await main(`(() => { const b = document.getElementById('f').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
  const fr = await plugin(`(() => { const e = document.getElementById('frame'); const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, scale: b.width / e.offsetWidth }; })()`);
  return { x: f.x + fr.x + p.x * fr.scale, y: f.y + fr.y + p.y * fr.scale };
}
// modifiers 는 CDP 의 값이다(Ctrl 2, Shift 8). 여러 요소 고르기(html-design.md 15절)를 사람이 누르는 그대로 본다
const CTRL = 2, SHIFT = 8;
async function mouse(type, p, modifiers = 0) {
  await send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, modifiers });
}
async function clickInner(p, modifiers = 0) {
  const q = await toPage(p);
  await mouse('mouseMoved', q, modifiers);
  await mouse('mousePressed', q, modifiers);
  await mouse('mouseReleased', q, modifiers);
}
async function dragInner(a, b) {
  const p = await toPage(a), q = await toPage(b);
  await mouse('mouseMoved', p);
  await mouse('mousePressed', p);
  for (let i = 1; i <= 6; i += 1) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x + ((q.x - p.x) * i) / 6, y: p.y + ((q.y - p.y) * i) / 6, button: 'left', buttons: 1 });
  await mouse('mouseReleased', q);
}
async function clickPluginButton(label) {
  const b = await waitFor(() => plugin(`(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.textContent === ${JSON.stringify(label)} || x.getAttribute('aria-label') === ${JSON.stringify(label)}) && !x.disabled); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`), `${label} 버튼`);
  const f = await main(`(() => { const b = document.getElementById('f').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
  const q = { x: f.x + b.x, y: f.y + b.y };
  await mouse('mouseMoved', q);
  await mouse('mousePressed', q);
  await mouse('mouseReleased', q);
}
const boxes = (keys) => inner(`(() => { const o = {}; for (const k of ${JSON.stringify(keys)}) { const b = document.querySelector('[data-aic-key="' + k + '"]').getBoundingClientRect(); o[k] = { x: b.left, y: b.top, width: b.width, height: b.height, bottom: b.bottom, right: b.right }; } return o; })()`);
// 편집 칸은 닫힌 채 시작하고 잰 값 표는 접혀 있으므로, 보이는 글(innerText)이 아니라 들어 있는 글(textContent)을 읽는다
const sideText = () => plugin(`document.getElementById('side').textContent`);
const idOf = async (key) => (await w.reads.readConcept(w.human, null, null, { forScreen: true })).body.elements.find((e) => e.key === key).id;
const rendered = () => events.filter((e) => e.event === 'rendered').length;

const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push(`통과: ${name}`);
  } catch (e) {
    results.push(`실패: ${name}: ${e.message}`);
    process.exitCode = 1;
  }
}

await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });

await step('작업본을 안쪽 srcdoc iframe 에 그리고 다 그린 뒤 그린 기준을 알린다', async () => {
  await waitFor(() => rendered() >= 1, 'rendered 알림', 15000);
  const vp = await inner(`({ w: innerWidth, h: innerHeight, cw: document.documentElement.clientWidth, scripts: document.scripts.length, overlay: !!document.querySelector('[data-aic-overlay]') })`);
  assert.deepEqual({ w: vp.w, h: vp.h }, { w: 390, h: 760 });
  assert.equal(vp.overlay, true);
  const title = await inner(`getComputedStyle(document.querySelector('[data-aic-key=title]')).fontSize`);
  assert.equal(title, '32px', '모바일 미디어 쿼리가 듣는다');
  const img = await inner(`(() => { const i = document.querySelector('[data-aic-key=photo]'); return { w: i.naturalWidth, done: i.complete }; })()`);
  assert.ok(img.w > 0, '그림이 data: 로 열린다');
});

const cta = await idOf('cta');
await step('버튼을 누르면 그 요소를 가리키고, 링크는 움직이지 않는다', async () => {
  const b = (await boxes(['cta'])).cta;
  await inner(`window.scrollTo(0, ${Math.max(0, b.y - 300)})`);
  const after = (await boxes(['cta'])).cta;
  await clickInner({ x: after.x + after.width / 2, y: after.y + after.height / 2 });
  await waitFor(async () => /Picked element.*a "See more" \(cta\)/.test(await sideText()), '가리킨 요소 표시');
  const loc = await inner(`location.hash`);
  assert.equal(loc, '', '고르기 모드에서는 링크가 움직이지 않는다');
  await clickPluginButton('Send to AI');
  const share = await waitFor(() => calls.find((c) => c.method === 'shareSelection'), 'shareSelection');
  const p = share.params.payload;
  assert.equal(p.element, cta);
  assert.equal(p.viewport.width, 390);
  assert.equal(p.viewport.innerWidth, 390);
  assert.equal(p.measured[cta].lines, 1);
  assert.ok(Math.abs(p.measured[cta].width - after.width) < 1, `잰 폭 ${p.measured[cta].width}, 실제 ${after.width}`);
  assert.equal(p.texts[cta], 'See more');
});

const [caption, title] = [await idOf('caption'), await idOf('title')];
let gapAtSelection = null;
await step('제목과 사진 설명 사이를 끌면 두 요소와 당시 간격을 잡는다', async () => {
  await inner(`window.scrollTo(0, 0)`);
  const b = await boxes(['caption', 'title']);
  const y = (b.caption.bottom + b.title.y) / 2;
  await dragInner({ x: 40, y: y - 3 }, { x: 300, y: y + 3 });
  await waitFor(async () => /Picked area/.test(await sideText()), '가리킨 영역 표시');
  await clickPluginButton('Send to AI');
  const share = await waitFor(() => calls.filter((c) => c.method === 'shareSelection')[1], '두 번째 shareSelection');
  const p = share.params.payload;
  assert.equal(p.kind, 'area');
  assert.deepEqual([p.gap.a, p.gap.b], [caption, title]);
  const real = Math.round((b.title.y - b.caption.bottom) * 10) / 10;
  assert.ok(Math.abs(p.gap.px - real) < 0.6, `잡은 간격 ${p.gap.px}, 실제 ${real}`);
  gapAtSelection = p.gap.px;
  const marks = await inner(`(() => { const h = document.querySelector('[data-aic-overlay]'); return !!h; })()`);
  assert.ok(marks);
});

await step('AI 가 모바일에서만 간격을 줄이면 다시 그린 뒤 같은 두 요소의 새 간격을 호스트에 보낸다', async () => {
  const before = rendered();
  // 사진 설명의 아래 여백을 없애면 이 샘플은 figure 가 남은 높이를 채우므로 오히려 간격이 넓어진다(실제로 돌려 본 결과).
  // 그래서 첫 구역의 모바일 최소 높이를 풀어 사진과 제목 사이의 남는 높이를 없앤다
  ok(await w.apply(w.human, await w.latest(), [{ op: 'style.set', input: { element: await idOf('hero'), property: 'min-height', value: '0', media: 'mobile' } }]));
  pushes.push({ aic: 1, event: 'change', rev: await w.latest() });
  await waitFor(() => rendered() > before, '다시 그린 rendered');
  const report = await waitFor(() => calls.find((c) => c.method === 'reportMeasurement'), 'reportMeasurement');
  const b = await boxes(['caption', 'title']);
  const real = Math.round((b.title.y - b.caption.bottom) * 10) / 10;
  assert.equal(report.params.selection, 'sel2');
  assert.equal(report.params.payload.rev, await w.latest());
  assert.ok(Math.abs(report.params.payload.gap.px - real) < 0.6, `다시 잰 간격 ${report.params.payload.gap.px}, 실제 ${real}`);
  assert.ok(report.params.payload.gap.px < gapAtSelection, `간격이 줄었다: ${gapAtSelection} 에서 ${report.params.payload.gap.px}`);
  assert.match(await sideText(), new RegExp(`${gapAtSelection}px\\s*${report.params.payload.gap.px}px`));
});

await step('여러 요소: Shift 를 누른 채 누르면 요소를 더하고, 보내면 두 요소를 같은 때 잰 값으로 보내며, Ctrl 이나 Shift 로 다시 누르면 뺀다(html-design.md 15절)', async () => {
  // 제목이 위쪽에 오게 내려 두 요소가 함께 보이게 한다
  await inner(`(() => { const t = document.querySelector('[data-aic-key=title]'); window.scrollTo(0, t.getBoundingClientRect().top + scrollY - 120); return true; })()`);
  await sleep(200);
  const center = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
  const b = await boxes(['title', 'cta']);
  await clickInner(center(b.title));
  await waitFor(async () => /Picked element.*h1 "Garden on the Water" \(title\)/.test(await sideText()), '제목을 고름');
  await clickInner(center(b.cta), SHIFT);
  await waitFor(async () => /Picked elements \(2\)/.test(await sideText()), '두 요소를 함께 고름');
  assert.match(await plugin(`document.getElementById('talkBar').textContent`), /Picked: 2 elements \(h1 "Garden on the Water", a "See more"\)/);
  assert.equal(await inner(`location.hash`), '', 'Shift 로 눌러도 링크는 움직이지 않는다');
  const sent = calls.filter((c) => c.method === 'shareSelection').length;
  await clickPluginButton('Send to AI');
  const share = await waitFor(() => calls.filter((c) => c.method === 'shareSelection')[sent], '여러 요소의 shareSelection');
  const p = share.params.payload;
  assert.equal(p.kind, 'elements');
  assert.deepEqual(p.elements, [title, cta]);
  assert.deepEqual(Object.keys(p.measured).sort(), [cta, title].sort());
  const now = await boxes(['title', 'cta']);
  for (const [id, k] of [[title, 'title'], [cta, 'cta']]) assert.ok(Math.abs(p.measured[id].y - now[k].y) < 1, `${k} 의 잰 y ${p.measured[id].y}, 실제 ${now[k].y}`);
  const described = runner.call(htmlDesign, 'describeSelection', [await snapNow(), { selection: p }]);
  assert.match(described.text, /Picked elements \(2, in the order picked\):/);
  // Ctrl 로 버튼을 다시 누르면 빼서 제목 하나가 남고, Shift 로 제목도 빼면 고른 것이 없다
  await clickInner(center(now.cta), CTRL);
  await waitFor(async () => { const s = await sideText(); return /Picked element.*\(title\)/.test(s) && !/Picked elements/.test(s); }, '버튼을 뺌');
  await clickInner(center(now.title), SHIFT);
  await waitFor(async () => /Nothing is picked yet\./.test(await sideText()), '고른 것이 없음');
});

await step('미리보기에서는 메뉴 버튼이 원래대로 메뉴를 펼친다', async () => {
  await clickPluginButton('Preview');
  await sleep(200);
  const t = (await boxes(['menu-toggle']))['menu-toggle'];
  await clickInner({ x: t.x + t.width / 2, y: t.y + t.height / 2 });
  await waitFor(() => inner(`document.querySelector('[data-aic-key=menu]').open`), '메뉴 펼침');
  await clickInner({ x: t.x + t.width / 2, y: t.y + t.height / 2 });
  await waitFor(async () => !(await inner(`document.querySelector('[data-aic-key=menu]').open`)), '메뉴 닫힘');
  await clickPluginButton('Pick');
});

// sol 리뷰 F2: 보통 상태에서 배경색을 바꾸면 원본 .btn:hover 의 배경색까지 사라졌다. 이제는 남아야 한다
await step('보통 상태에서 버튼 배경색을 바꿔도 가리킬 때는 원본 hover 색이 남는다', async () => {
  const bg = () => inner(`getComputedStyle(document.querySelector('[data-aic-key=cta]')).backgroundColor`);
  await mouse('mouseMoved', { x: 5, y: 5 });
  await sleep(300);
  const originalHover = await (async () => {
    const b = (await boxes(['cta'])).cta;
    await mouse('mouseMoved', await toPage({ x: b.x + b.width / 2, y: b.y + b.height / 2 }));
    await sleep(400);
    const v = await bg();
    await mouse('mouseMoved', { x: 5, y: 5 });
    await sleep(400);
    return v;
  })();
  const before = rendered();
  ok(await w.apply(w.human, await w.latest(), [{ op: 'style.set', input: { element: cta, property: 'background-color', value: '#aa1122' } }]));
  pushes.push({ aic: 1, event: 'change', rev: await w.latest() });
  await waitFor(() => rendered() > before, '다시 그린 rendered');
  await sleep(400);
  assert.equal(await bg(), 'rgb(170, 17, 34)', '보통 때는 바꾼 색');
  const b = (await boxes(['cta'])).cta;
  await mouse('mouseMoved', await toPage({ x: b.x + b.width / 2, y: b.y + b.height / 2 }));
  await sleep(400);
  assert.equal(await inner(`document.querySelector('[data-aic-key=cta]').matches(':hover')`), true, ':hover 가 맞는다');
  assert.equal(await bg(), originalHover, `가리킬 때는 원본 hover 색(${originalHover})`);
  assert.equal(originalHover, 'rgb(47, 93, 115)');
  await mouse('mouseMoved', { x: 5, y: 5 });
  await sleep(300);
});

let innerMobile = null;
await step('저장한 HTML 파일을 네트워크 없이 열면 플러그인 화면과 같은 값으로 그려진다', async () => {
  innerMobile = await inner(`(() => { window.scrollTo(0, 0); const t = document.querySelector('[data-aic-key=title]'); const r = document.createRange(); r.selectNodeContents(t); const tops = new Set([...r.getClientRects()].map((b) => Math.round(b.top))); const h = document.querySelector('[data-aic-key=header]').getBoundingClientRect(); const c = document.querySelector('[data-aic-key=caption]').getBoundingClientRect(); return { lines: tops.size, font: getComputedStyle(t).fontSize, header: h.top, headerH: h.height, hero: document.querySelector('[data-aic-key=hero]').getBoundingClientRect().height, gap: Math.round((t.getBoundingClientRect().top - c.bottom) * 10) / 10 }; })()`);
  await clickPluginButton('Save as HTML file');
  await waitFor(() => savedFile && fs.existsSync(savedFile), '저장한 파일');
  const html = fs.readFileSync(savedFile, 'utf8');
  assert.doesNotMatch(html, /<script|data-aic-overlay|asset:/);
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Network.enable', {}, sessionId);
  await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 }, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 760, deviceScaleFactor: 1, mobile: false }, sessionId);
  await send('Page.navigate', { url: `file:///${savedFile.replace(/\\/g, '/')}` }, sessionId);
  await sleep(800);
  const r = await send('Runtime.evaluate', { returnByValue: true, expression: `(() => { const t = document.querySelector('[data-aic-key=title]'); const r = document.createRange(); r.selectNodeContents(t); const tops = new Set([...r.getClientRects()].map((b) => Math.round(b.top))); const h = document.querySelector('[data-aic-key=header]').getBoundingClientRect(); const c = document.querySelector('[data-aic-key=caption]').getBoundingClientRect(); const i = document.querySelector('[data-aic-key=photo]'); const gap = Math.round((t.getBoundingClientRect().top - c.bottom) * 10) / 10; const hero = document.querySelector('[data-aic-key=hero]').getBoundingClientRect().height; window.scrollTo(0, 400); const after = document.querySelector('[data-aic-key=header]').getBoundingClientRect().top; return { lines: tops.size, font: getComputedStyle(t).fontSize, header: h.top, headerH: h.height, hero, gap, img: i.naturalWidth, headerAfterScroll: after, text: document.querySelector('[data-aic-key=cta]').textContent }; })()` }, sessionId);
  const file = r.result.value;
  assert.ok(file.img > 0, '그림이 파일 안에 있다');
  assert.equal(file.headerAfterScroll, 0, '스크롤한 뒤에도 머리말이 위에 남는다');
  const { img: _i, headerAfterScroll: _h, text: _t, ...same } = file;
  assert.deepEqual(same, innerMobile, `파일 ${JSON.stringify(same)} / 화면 ${JSON.stringify(innerMobile)}`);
  await send('Target.closeTarget', { targetId });
});

await step('AI 가 쓴 스크립트는 안쪽 화면에서 돌고 플러그인 화면과 호스트에 닿지 못한다. 덩어리는 위로 옮기고 지울 수 있다', async () => {
  const order = () => inner(`[...document.querySelectorAll('body > *, main > *')].map((e) => e.dataset.aicKey).filter(Boolean).join()`);
  const before = rendered();
  const script = [
    'const out = document.getElementById("out");',
    'out.textContent = "ran";',
    'let reached = "blocked";',
    'try { reached = window.parent.document.title ? "reached" : "reached"; } catch (e) {}',
    'out.dataset.parent = reached;',
    // 플러그인 화면인 척 호스트를 부르려 해도 플러그인 화면은 안쪽 화면의 메시지를 호스트로 넘기지 않는다
    'try { window.parent.postMessage({ aic: 1, id: 999, method: "saveOutput", params: { base: "x", format: "html" } }, "*"); window.top.postMessage({ aic: 1, id: 998, method: "saveOutput", params: {} }, "*"); } catch (e) {}',
  ].join(' ');
  const r = ok(await w.apply(w.ai, await w.latest(), [{ op: 'block.write', as: '$b', input: { html: `<section class="about" id="live"><h2>Live</h2><p id="out">waiting</p><script>${script}</script></section>`, after: 'header' } }]));
  pushes.push({ aic: 1, event: 'change', rev: await w.latest() });
  await waitFor(() => rendered() > before, '다시 그린 rendered');
  const ran = await waitFor(() => inner(`(() => { const o = document.getElementById('out'); return o && o.textContent === 'ran' ? { parent: o.dataset.parent, origin: String(window.origin) } : null; })()`), '스크립트가 돈다');
  assert.equal(ran.parent, 'blocked', '안쪽 화면은 플러그인 화면의 DOM 에 닿지 못한다');
  assert.equal(ran.origin, 'null', '안쪽 화면은 출처가 나뉘어 있다');
  await sleep(400);
  assert.equal(calls.filter((c) => c.method === 'saveOutput').length, 1, '안쪽 화면이 보낸 저장 요청은 호스트로 가지 않는다(앞 단계의 저장 한 번뿐)');
  const live = r.ids.$b;
  // 편집 칸의 덩어리 칸: 위로 옮기면 맨 위, 지우기는 한 번 더 묻는다
  const rowButton = (label, needle) => plugin(`(() => { const li = [...document.querySelectorAll('.sections li')].find((x) => x.querySelector('.name').textContent.includes(${JSON.stringify(needle)})); const b = li && [...li.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === ${JSON.stringify(label)} || x.textContent === ${JSON.stringify(label)}); if (!b || b.disabled) return false; b.click(); return true; })()`);
  assert.match(await order(), /^header,e\d+,/);
  assert.equal(await waitFor(() => rowButton('Move up', 'Live'), '위로 옮기기'), true);
  await waitFor(async () => (await order()).split(',')[0] !== 'header', '맨 위로 옮긴 차례');
  if (shots) {
    await plugin(`(() => { [...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === 'Edit panel').click(); return true; })()`);
    await sleep(300);
    await plugin(`(() => { const d = [...document.querySelectorAll('details.fold')].find((x) => x.querySelector('summary').textContent.startsWith('Blocks')); d.open = true; return true; })()`);
    await sleep(400);
    fs.mkdirSync(shots, { recursive: true });
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, 'html-design-blocks.png'), Buffer.from(shot.data, 'base64'));
    await plugin(`(() => { [...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === 'Edit panel').click(); return true; })()`);
  }
  assert.equal(await waitFor(() => rowButton('Remove block', 'Live'), '덩어리 지우기'), true);
  assert.equal(await waitFor(() => rowButton('Remove', 'Live'), '지우기 확인'), true);
  await waitFor(async () => !(await inner(`Boolean(document.getElementById('live'))`)), '지운 뒤');
  assert.equal((await snapNow()).records[live], undefined);
});

await step('작업의 파일: [Add file] 이 pickFile 로 고른 그림을 고른 요소 뒤에 놓고, 화면은 readFile 의 그림을 원본 크기로 그린다. 저장 파일에는 asset: 그대로 두고 assets 에 적는다', async () => {
  const before = rendered();
  const clicked = await plugin(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent === 'Add file'); if (!b) return false; b.click(); return true; })()`);
  assert.equal(clicked, true, '편집 칸에 [Add file] 이 있다');
  const op = await waitFor(() => calls.find((c) => c.method === 'applyOperation' && c.params.steps.some((x) => x.op === 'file.add')), 'file.add 조작');
  const input = op.params.steps[0].input;
  assert.deepEqual({ file: input.file, fileName: input.fileName, insert: input.insert, width: input.width, height: input.height }, { file: 'file-3', fileName: 'Site Map.png', insert: 'image', width: 400, height: 300 });
  await waitFor(() => rendered() > before, '다시 그린 rendered');
  const img = await waitFor(() => inner(`(() => { const i = [...document.images].find((x) => x.alt === 'Site Map.png'); return i && i.src.startsWith('data:image/png') && i.complete ? { w: i.getBoundingClientRect().width, attrW: i.getAttribute('width') } : null; })()`), '줄인 그림을 그림');
  assert.equal(img.attrW, '400', '원본 크기를 width 로 적는다');
  assert.ok(img.w > 100, `1×1 줄인 그림도 원본 크기로 늘여 그린다(${img.w})`);
  const out = runner.call(htmlDesign, 'renderOutput', [await snapNow(), { format: 'html' }]);
  assert.match(out.content, /<img src="asset:site-map" alt="Site Map\.png" width="400" height="300"/);
  assert.deepEqual(out.assets, [{ key: 'site-map', file: 'file-3' }]);
  const list = await plugin(`(() => { const d = [...document.querySelectorAll('details.fold')].find((x) => x.querySelector('summary').textContent.startsWith('Files')); return d ? d.textContent : null; })()`);
  assert.match(list ?? '', /asset:site-map/);
  // 알림은 논리의 영어 summary 대신 화면 언어의 짧은 글이다. 파일 줄의 asset 이름과 설명 사이는 띄운다(코어 세션 2026-11-25 실제 시험)
  assert.equal(await plugin(`document.getElementById('toast').textContent`), 'File added as asset:site-map');
  assert.equal(await plugin(`getComputedStyle(document.querySelector('.sections .id')).marginLeft`), '6px');
});

await step('파일 넣기: 고른 요소가 빈 틀이면 그림을 그 안에 넣고, 그림이 overflow 를 숨기는 틀에 가려지면 사람에게 알린다(html-design.md 14절)', async () => {
  // AI 가 높이가 정해지고 넘친 것을 숨기는 그림 자리를 둔다(코어 세션이 slides 에서 실제로 본 모양과 같다)
  const r = ok(await w.apply(w.ai, await w.latest(), [{ op: 'block.write', as: '$b', input: { html: '<section class="frame-box" style="height:300px;overflow:hidden"><figure class="spot" style="margin:0;height:300px"></figure></section>' } }]));
  pushes.push({ aic: 1, event: 'change', rev: await w.latest() });
  const html = () => w.reads.readConcept(w.human, null, null, { forScreen: true }).then((c) => (c.withOthers ?? c.body).current.html);
  const keyIn = (h, re) => re.exec(h)?.[1];
  const figure = await waitFor(async () => keyIn(await html(), /<figure class="spot"[^>]*data-aic-key="(e\d+)"/), 'AI 가 둔 그림 자리');
  assert.ok(r);
  const pickKey = async (k) => {
    await waitFor(() => inner(`(() => { const e = document.querySelector('[data-aic-key="${k}"]'); if (!e) return false; e.scrollIntoView({ block: 'center' }); return true; })()`), `${k} 가 그려짐`);
    await sleep(200);
    const b = (await boxes([k]))[k];
    await clickInner({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
    await sleep(400);
  };
  const addFile = () => plugin(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent === 'Add file'); if (!b) return false; b.click(); return true; })()`);
  await pickKey(figure);
  assert.equal(await addFile(), true);
  const inside = await waitFor(async () => keyIn(await html(), new RegExp(`data-aic-key="${figure}"><img src="asset:(site-map-\\d+)"[^>]*object-fit:contain`)), '빈 figure 안의 그림');
  await waitFor(() => inner(`(() => { const i = document.querySelector('figure.spot img'); return Boolean(i && i.complete && i.getBoundingClientRect().height > 100); })()`), '틀을 채운 그림');
  await sleep(600);
  assert.doesNotMatch(await plugin(`document.getElementById('toast').textContent`), /hidden by the box/, '틀 안에 넣은 그림은 보인다');
  // 그 그림을 고르고 하나 더 넣으면 그 뒤, 높이가 정해진 틀 아래로 밀려 가려진다. 사람에게 알린다
  const first = keyIn(await html(), new RegExp(`<img src="asset:${inside}"[^>]*data-aic-key="(e\\d+)"`));
  await pickKey(first);
  assert.equal(await addFile(), true);
  await waitFor(() => plugin(`(() => { const t = document.getElementById('toast'); return !t.hidden && /hidden by the box around it/.test(t.textContent); })()`), '가려졌다는 알림', 15000);
  // 뒤 단계(한국어 화면에서 site-map 빼기)가 그대로 돌게 이 단계에서 넣은 것을 치운다
  const names = [...new Set([...(await html()).matchAll(/asset:(site-map-\d+)/g)].map((m) => m[1]))];
  ok(await w.apply(w.ai, await w.latest(), names.map((name) => ({ op: 'file.remove', input: { name } }))));
  pushes.push({ aic: 1, event: 'change', rev: await w.latest() });
  await waitFor(async () => !/site-map-\d/.test(await html()), '넣은 그림을 치움');
});

await step('언어: 호스트가 language: ko 를 주면 화면을 다시 열었을 때 lang 이 ko 이고 보내는 칸과 버튼이 한국어다', async () => {
  screenLanguage = 'ko';
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
  await waitFor(() => plugin(`document.documentElement.lang === 'ko' && Boolean(document.querySelector('#talkBar button'))`), '한국어 화면', 15000);
  const seen = await plugin(`(() => ({
    title: document.title,
    talk: document.getElementById('talkBar').getAttribute('aria-label'),
    buttons: [...document.querySelectorAll('button')].map((b) => b.textContent || b.getAttribute('aria-label')),
  }))()`);
  assert.equal(seen.title, 'HTML 디자인');
  assert.equal(seen.talk, '고른 것을 AI 에게 보내기');
  for (const name of ['AI 에게 보내기', '고르기', 'HTML 파일로 저장']) assert.ok(seen.buttons.includes(name), `${name}: ${JSON.stringify(seen.buttons)}`);
  // 한국어 화면에서 파일을 빼면 알림도 한국어다. 앞 단계에서 고른 요소가 없어 그림은 새 덩어리에 놓였으므로 그 덩어리도 빠진다
  const opened = await waitFor(() => plugin(`(() => { const b = document.querySelector('button[aria-label="파일 빼기"]'); if (!b) return false; b.click(); return true; })()`), '파일 빼기 버튼');
  assert.equal(opened, true);
  await waitFor(() => plugin(`(() => { const b = [...document.querySelectorAll('.sections button')].find((x) => x.textContent === '지우기'); if (!b) return false; b.click(); return true; })()`), '빼기 확인');
  const said = await waitFor(() => plugin(`(() => { const t = document.getElementById('toast'); return !t.hidden && /파일을 뺐습니다/.test(t.textContent) ? t.textContent : null; })()`), '한국어 알림');
  assert.equal(said, 'asset:site-map 파일을 뺐습니다. 이 그림만 있던 덩어리도 뺐습니다.');
  assert.doesNotMatch(JSON.stringify((await snapNow()).records), /site-map/, '빈 figure 덩어리가 남지 않는다');
});

if (shots) {
  fs.mkdirSync(shots, { recursive: true });
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, 'html-design.png'), Buffer.from(shot.data, 'base64'));
}

for (const r of results) console.log(r);
if (problems.length) { console.log(`브라우저 오류 ${problems.length}개:\n${problems.join('\n')}`); process.exitCode = 1; }
console.log('화면 값:', JSON.stringify(innerMobile));
// 브라우저에게 스스로 끝내라고 먼저 말한다. Windows 에서는 kill 만으로 Edge 가 남아, 다음 실행이 같은 포트의 옛 브라우저에 붙어 단계가 어긋난다(plugin-svg 724cf38 과 같다)
await Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]);
browser.kill();
server.close();
await w.storage.close();
setTimeout(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} process.exit(process.exitCode ?? 0); }, 400);
