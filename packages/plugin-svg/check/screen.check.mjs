// SVG 그림 화면을 실제 브라우저에서 끝까지 눌러 본다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-svg/check/screen.check.mjs
// 코어의 실제 Engine 과 Reads 로 작업을 만들고, 호스트 대신 작은 서버와 호스트 흉내 페이지가 플러그인 화면을
// sandbox iframe(allow-scripts)과 server.ts 의 PLUGIN_CSP 그대로 띄운다(HTML 디자인의 check/screen.check.mjs 와 같은 방법).
// 선택 보내기와 저장은 호스트 계약(plugin-guide 4.4절)대로 이 스크립트가 받는다. 4320 서버와 data/ 는 쓰지 않는다.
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
import { makeGrid, pieceRect } from '../../image-quad/src/index.ts';
import { svgPlugin, pluginDir } from '../src/load.ts';
import { bigState } from '../src/big.ts';

const PORT = Number(process.env.AIC_PORT ?? 4481);
const DEBUG = PORT + 1;
const here = path.dirname(fileURLToPath(import.meta.url));
const serverTs = fs.readFileSync(path.resolve(here, '../../core/src/host/server.ts'), 'utf8');
const PLUGIN_CSP = /const PLUGIN_CSP = "([^"]*)"/.exec(serverTs)[1];
const HOST_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-svg-screen-'));
const shots = process.env.AIC_SHOTS ?? null;

// ---- 코어와 가짜 호스트 ----
// 그림이 없는 작업 하나(시작 화면)와, 고양이 마당 샘플로 시작한 작업 하나를 둔다. 가짜 호스트는 cur 가 가리키는 작업에 답한다
const wIcon = await world('sqlite::memory:', [svgPlugin]);
const wScene = await world('sqlite::memory:', [svgPlugin]);
ok(await wScene.apply(wScene.human, wScene.first, [{ op: 'canvas.start', input: { sample: 'scene', reason: '복잡한 그림을 보려고' } }]));
let cur = wIcon;
let big = null; // 부품 2,000개 그림을 보일 때의 읽기 응답
let capsNow = { edit: true, selection: true, conceptSelection: true, output: ['html'] };
const calls = [];
const events = [];
const pushes = [];
let tokenSeq = 0;
let savedFile = null;
const snapNow = (w) => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.human.participant)));
const answers = {
  readConcept: async () => (big ? { ...big, renderToken: `t${(tokenSeq += 1)}` } : { ok: true, ...(await cur.reads.readConcept(cur.human, null, null, { forScreen: true })), renderToken: `t${(tokenSeq += 1)}` }),
  capabilities: async () => capsNow,
  applyOperation: async (req) => cur.engine.apply(cur.human, { requestId: `ui-${Math.random()}`, ...req }),
  shareSelection: async () => ({ ok: true, selection: `sel${calls.filter((c) => c.method === 'shareSelection').length}` }),
  saveOutput: async (p) => {
    const out = runner.call(svgPlugin, 'renderOutput', [await snapNow(cur), { format: p.format, revision: p.base }]);
    if (!out.ok) return { ok: false, error: out.error, summary: out.summary };
    savedFile = path.join(tmp, out.fileName);
    fs.writeFileSync(savedFile, out.content);
    return { ok: true, artifact: 'a1', fileName: out.fileName };
  },
};
const HOST = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%}iframe{display:block;width:100vw;height:100vh;border:0}</style></head><body><iframe id="f" sandbox="allow-scripts" src="/plugin"></iframe><script src="/host.js"></script></body></html>`;
const HOSTJS = `const f = document.getElementById('f');
addEventListener('message', async (e) => {
  if (e.source !== f.contentWindow || !e.data || e.data.aic !== 1) return;
  const d = e.data;
  if (d.event) { fetch('/api/event', { method: 'POST', body: JSON.stringify(d) }); return; }
  const j = await (await fetch('/api/call', { method: 'POST', body: JSON.stringify({ method: d.method, params: d.params }) })).json();
  f.contentWindow.postMessage(j.error ? { aic: 1, id: d.id, error: j.error } : { aic: 1, id: d.id, result: j.result }, '*');
});
setInterval(async () => { for (const m of await (await fetch('/api/push')).json()) f.contentWindow.postMessage(m, '*'); }, 120);`;
const body = (req) => new Promise((r) => { let s = ''; req.on('data', (d) => (s += d)); req.on('end', () => r(s ? JSON.parse(s) : null)); });
const server = http.createServer(async (req, res) => {
  const send = (status, text, type, csp) => { res.writeHead(status, { 'content-type': type, ...(csp ? { 'content-security-policy': csp } : {}) }); res.end(text); };
  try {
    if (req.url === '/') return send(200, HOST, 'text/html; charset=utf-8', HOST_CSP);
    if (req.url === '/host.js') return send(200, HOSTJS, 'text/javascript');
    if (req.url === '/plugin') return send(200, fs.readFileSync(path.join(pluginDir, 'ui/index.html')), 'text/html; charset=utf-8', PLUGIN_CSP);
    if (req.url === '/api/event') { events.push({ ...(await body(req)), at: Date.now() }); return send(200, '{}', 'application/json'); }
    if (req.url === '/api/push') return send(200, JSON.stringify(pushes.splice(0)), 'application/json');
    if (req.url === '/api/call') {
      const { method, params } = await body(req);
      calls.push({ method, params, at: Date.now() });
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
let darkMode = false;
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) { waits.get(m.id)?.(m); waits.delete(m.id); return; }
  if (m.method === 'Target.attachedToTarget') {
    const s = m.params.sessionId;
    sessions.add(s);
    for (const x of ['Runtime.enable', 'Log.enable', 'Page.enable']) send(x, {}, s).catch(() => {});
    if (darkMode) send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, s).catch(() => {});
    send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false }, s).catch(() => {});
  }
  if (m.method === 'Target.detachedFromTarget') sessions.delete(m.params.sessionId);
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon/.test(m.params.entry.url ?? '')) problems.push(m.params.entry.text);
};
await send('Runtime.enable');
await send('Page.enable');
await send('Log.enable');
await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
const W = 1200;
const H = 860;
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });

async function waitFor(fn, what, ms = 8000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(60);
  }
  throw new Error(`기다리다 끝남: ${what}${last ? ` (${last.message})` : ''}`);
}

/** 플러그인 frame 안에서 식을 돌린다. 다른 프로세스의 frame 이면 그 세션에서 돈다. 격리된 world 라 DOM 만 본다. */
async function plugin(expression) {
  for (const s of [undefined, ...sessions]) {
    let tree;
    try { tree = await send('Page.getFrameTree', {}, s); } catch { continue; }
    const frames = [];
    const walk = (n) => { frames.push(n.frame); for (const c of n.childFrames ?? []) walk(c); };
    walk(tree.frameTree);
    for (const f of frames.filter((x) => /\/plugin$/.test(x.url))) {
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
const main = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true })).result.value;
const framePos = () => main(`(() => { const b = document.getElementById('f').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
/** 그림의 위치와 확대. zoom 은 그림 단위 하나가 몇 화면 픽셀인지다. */
const paperNow = () => plugin(`(() => { const p = document.getElementById('paper'); const b = p.getBoundingClientRect(); const s = document.getElementById('stage').getBoundingClientRect(); const vb = p.querySelector('svg').viewBox.baseVal; return { left: b.left, top: b.top, width: b.width, height: b.height, zoom: b.width / vb.width, stage: { left: s.left, top: s.top, width: s.width, height: s.height }, style: p.getAttribute('style') }; })()`);
async function toPage(x, y) {
  const f = await framePos();
  const p = await paperNow();
  return { x: f.x + p.left + x * p.zoom, y: f.y + p.top + y * p.zoom };
}
const mouse = (type, p, extra = {}) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra });
async function clickAt(q) { await mouse('mouseMoved', q, { buttons: 0 }); await mouse('mousePressed', q); await mouse('mouseReleased', q); await sleep(80); }
const clickDrawing = async (x, y) => clickAt(await toPage(x, y));
async function dragPage(p, q, steps = 8) {
  await mouse('mouseMoved', p, { buttons: 0 });
  await mouse('mousePressed', p);
  for (let i = 1; i <= steps; i += 1) await mouse('mouseMoved', { x: p.x + ((q.x - p.x) * i) / steps, y: p.y + ((q.y - p.y) * i) / steps });
  await mouse('mouseReleased', q);
  await sleep(100);
}
async function pluginPoint(selectorExpr, what) {
  const b = await waitFor(() => plugin(`(() => { const b = ${selectorExpr}; if (!b || b.disabled) return null; b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`), what);
  const f = await framePos();
  return { x: f.x + b.x, y: f.y + b.y };
}
const buttonExpr = (label, scope = 'document') => `[...${scope}.querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(label)} || x.getAttribute('aria-label') === ${JSON.stringify(label)})`;
const clickButton = async (label, scope) => clickAt(await pluginPoint(buttonExpr(label, scope), `${label} 버튼`));
const buttonState = (label) => plugin(`(() => { const b = ${buttonExpr(label)}; return b ? { disabled: b.disabled, title: b.title } : null; })()`);
/** 칸에 글을 넣는다. 화면은 input 이벤트로 받는다. */
const setField = (aria, text) => plugin(`(() => { const e = document.querySelector('[aria-label=${JSON.stringify(aria)}]'); e.value = ${JSON.stringify(text)}; e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const sideText = () => plugin(`document.getElementById('side').innerText`);
const rendered = () => events.filter((e) => e.event === 'rendered').length;
const lastCall = (method) => calls.filter((c) => c.method === method).at(-1);
const callCount = (method) => calls.filter((c) => c.method === method).length;
const screen = async (w = cur) => (await w.reads.readConcept(w.human, null, null, { forScreen: true })).body;
const partNamed = async (name, w = cur) => (await screen(w)).parts.find((p) => p.name === name);
const close = (a, b, eps, what = '') => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} 와 ${b} 가 ${eps} 보다 더 다르다`);
async function tool(label) { await clickButton(label, `document.getElementById('bar')`); }
async function changed() {
  const before = rendered();
  pushes.push({ aic: 1, event: 'change', rev: null });
  await waitFor(() => rendered() > before, '바뀜 뒤 다시 그림');
  await sleep(120);
}
async function shot(name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  const s = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, name), Buffer.from(s.data, 'base64'));
}
/** 선택과 말을 보내고 보낸 내용을 돌려준다. */
async function share(said = '') {
  const before = callCount('shareSelection');
  if (said) await setField('Message about this selection', said);
  await clickButton('Send to AI');
  return (await waitFor(() => callCount('shareSelection') > before && lastCall('shareSelection'), 'shareSelection')).params;
}
async function applied(before) {
  return (await waitFor(() => callCount('applyOperation') > before && lastCall('applyOperation'), 'applyOperation')).params;
}

const results = [];
async function step(name, fn, opts = {}) {
  try {
    // 앞 단계가 중간에 실패해도 다음 단계가 같은 보기에서 시작하게 그림을 칸에 맞춘다. 오른쪽 칸은 숨긴 채 시작하므로
    // (rawdev 2026-11-24) 옆 칸의 글과 부품 목록을 보는 단계를 위해 열어 둔다. 숨긴 채 시작하는 것은 '간단한 화면' 단계가 본다
    await plugin(`(() => { if (document.getElementById('bar').hidden) return true; const q = (a) => document.querySelector('#bar [aria-label="' + a + '"]'); if (document.getElementById('side').hidden && ${opts.side !== false}) q('Parts and info').click(); q('Fit to screen').click(); return true; })()`).catch(() => {});
    await fn();
    results.push(`통과: ${name}`);
  } catch (e) {
    results.push(`실패: ${name}: ${e.message}`);
    process.exitCode = 1;
  }
}

await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });

await step('시작 화면: 그림이 없으면 샘플 둘과 빈 그림을 보이고, 샘플을 고르면 canvas.start 를 보낸다', async () => {
  await waitFor(() => rendered() >= 1, '첫 rendered', 15000);
  const start = await plugin(`(() => { const v = document.getElementById('startView'); return { shown: !v.hidden, cards: [...v.querySelectorAll('.card h3')].map((h) => h.textContent), text: v.innerText, main: document.getElementById('main').hidden }; })()`);
  assert.equal(start.shown, true);
  assert.equal(start.main, true);
  assert.deepEqual(start.cards, ['Rocket icon', 'Yard with a cat', 'Empty picture']);
  assert.match(start.text, /64×64, 13 parts/);
  assert.match(start.text, /512×512, 52 parts/);
  await shot('start.png');
  const before = callCount('applyOperation');
  await clickAt(await pluginPoint(`[...document.querySelectorAll('.card')].find((c) => c.querySelector('h3').textContent === 'Rocket icon').querySelector('button')`, '로켓 아이콘 시작 버튼'));
  const op = await applied(before);
  assert.deepEqual(op.steps, [{ op: 'canvas.start', input: { sample: 'icon', reason: 'The person chose sample icon (Rocket icon) on the screen' } }]);
  await waitFor(() => plugin(`!document.getElementById('main').hidden && document.querySelectorAll('#paper svg [id]').length === 13`), '아이콘을 그림');
});

await step('간단한 화면: 위쪽 줄은 아이콘 한 줄이고, 오른쪽 칸과 도구 설명과 보내는 칸은 숨긴 채 시작하며, 조각 격자와 저장은 메뉴에 있다', async () => {
  const look = () => plugin(`(() => { const r = (id) => { const e = document.getElementById(id); const b = e.getBoundingClientRect(); return { hidden: e.hidden, w: Math.round(b.width), h: Math.round(b.height), top: b.top, bottom: b.bottom, left: b.left, right: b.right }; }; return { bar: r('bar'), stage: r('stage'), paper: r('paper'), side: r('side'), note: r('stageNote'), talk: r('talkBar'), vw: document.documentElement.clientWidth, vh: document.documentElement.clientHeight, menus: [...document.querySelectorAll('.menu')].map((m) => m.hidden), barText: document.getElementById('bar').innerText, noteText: document.getElementById('stageNote').innerText, pressed: Object.fromEntries([...document.querySelectorAll('#bar [aria-pressed]')].filter((b) => !b.closest('[data-mark-pen="panel"]')).map((b) => [b.getAttribute('aria-label'), b.getAttribute('aria-pressed')])) }; })()`);
  const v = await look();
  assert.ok(v.bar.h <= 40, `위쪽 줄이 얇은 한 줄이다(높이 ${v.bar.h})`);
  assert.match(v.barText.replace(/\s+/g, ' ').trim(), /^Fill Stroke − \d+% \+ 64×64$/, '위쪽 줄에 늘 보이는 글은 색 칸의 이름, 확대 비율, 그림 크기뿐이다');
  assert.deepEqual([v.side.hidden, v.note.hidden, v.talk.hidden, v.menus], [true, true, true, [true, true]]);
  // the mark pen's own window (colors and modes) is left out; the pen button starts off
  assert.deepEqual(v.pressed, { Select: 'true', Point: 'false', 'Move parts': 'false', Pan: 'false', 'Mark pen': 'false', 'Tool help': 'false', 'Parts and info': 'false' });
  assert.ok(v.stage.w >= v.vw - 20 && v.stage.bottom >= v.vh - 12, `그림 칸이 화면을 다 쓴다(칸 ${v.stage.w}×${v.stage.h}, 창 ${v.vw}×${v.vh})`);
  await shot('simple-start.png');
  // 고른다고 오른쪽 칸이 열리지 않고 그림 칸의 크기도 그대로다. 보내는 칸은 그림 칸 위에 뜨고 화면에 맞춘 그림을 가리지 않는다
  await clickDrawing(32, 40);
  await waitFor(() => plugin(`!document.getElementById('talkBar').hidden`), '보내는 칸이 뜸');
  let w = await look();
  assert.equal(w.side.hidden, true);
  assert.deepEqual([w.stage.w, w.stage.h, w.paper.w, w.paper.top], [v.stage.w, v.stage.h, v.paper.w, v.paper.top], '고를 때 그림 칸과 그림이 움직이지 않는다');
  assert.ok(w.talk.top >= w.stage.top && w.talk.bottom <= w.stage.bottom && w.talk.left >= w.stage.left && w.talk.right <= w.stage.right, '보내는 칸은 그림 칸 안에 뜬다');
  assert.ok(w.talk.top - w.stage.top <= 16, `보내는 칸은 그림 칸의 위쪽, 위쪽 줄 바로 아래에 뜬다(칸 위 ${w.talk.top}, 그림 칸 위 ${w.stage.top})`);
  assert.ok(w.talk.bottom <= w.paper.top, `보내는 칸이 그림을 가리지 않는다(칸 아래 ${w.talk.bottom}, 그림 위 ${w.paper.top})`);
  await shot('simple-picked.png');
  await clickButton('Clear selection');
  await waitFor(() => plugin(`document.getElementById('talkBar').hidden`), '보내는 칸이 사라짐');
  // 오른쪽 칸: 버튼으로 열고 닫는다. 열면 그림 칸이 그만큼 좁아지고 그림을 다시 맞춘다
  await clickButton('Parts and info');
  await waitFor(() => plugin(`!document.getElementById('side').hidden && document.querySelectorAll('.tree .row').length > 0`), '오른쪽 칸이 열림');
  await sleep(150);
  w = await look();
  assert.equal(w.side.w, 320);
  assert.equal(w.pressed['Parts and info'], 'true');
  assert.ok(w.stage.w <= v.stage.w - 320 && w.paper.right <= w.stage.right, '그림 칸이 좁아지고 그림이 그 안에 들어온다');
  await clickButton('Parts and info');
  await waitFor(() => plugin(`document.getElementById('side').hidden`), '오른쪽 칸이 닫힘');
  await sleep(150);
  assert.equal((await look()).stage.w, v.stage.w);
  // 도구 설명: 버튼으로 켜면 그림 아래에 지금 도구의 설명이 나온다
  await clickButton('Tool help');
  w = await look();
  assert.equal(w.note.hidden, false);
  assert.match(w.noteText, /^Select: Click a part to select its outermost group first[\s\S]*Selecting alone does not tell AI\. Send it from that box\.[\s\S]*mark pen[\s\S]*not part of the picture\.$/);
  await tool('Point');
  assert.match((await look()).noteText, /^Point: Click a spot/);
  await tool('Select');
  await clickButton('Tool help');
  assert.equal((await look()).note.hidden, true);
  // 메뉴: 누르면 버튼 아래에 열리고, 한 번에 하나만 열리며, Esc 나 바깥을 누르면 닫힌다
  await clickButton('View');
  const menu = await plugin(`(() => { const m = document.querySelector('[aria-label="View menu"]'); const b = m.getBoundingClientRect(); const g = document.getElementById('gridRange').getBoundingClientRect(); return { hidden: m.hidden, left: b.left, right: b.right, top: b.top, range: g.width, text: m.innerText.replace(/\\s+/g, ' ').trim(), vw: document.documentElement.clientWidth, barBottom: document.getElementById('bar').getBoundingClientRect().bottom }; })()`);
  assert.equal(menu.hidden, false);
  assert.ok(menu.left >= 0 && menu.right <= menu.vw && menu.top >= menu.barBottom - 1 && menu.range > 40, '메뉴가 창 안에서 위쪽 줄 아래에 열린다');
  assert.match(menu.text, /^View Piece grid off, levels 0 to \d+ Show nodes$/);
  await shot('simple-menu.png');
  await clickButton('Save');
  assert.deepEqual((await look()).menus, [true, false], '다른 메뉴를 열면 앞의 메뉴는 닫힌다');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await waitFor(async () => (await look()).menus.every(Boolean), 'Esc 로 메뉴가 닫힘');
  await clickButton('View');
  assert.deepEqual((await look()).menus, [false, true]);
  await clickDrawing(2, 2);
  await waitFor(async () => (await look()).menus.every(Boolean), '바깥을 눌러 메뉴가 닫힘');
}, { side: false });

const ids = {};
for (const [k, name] of Object.entries({ body: '몸통', window: '창문', rim: '창문 테두리', flame: '불꽃', flameIn: '안쪽 불꽃', flameOut: '바깥 불꽃', fin: '가운데 날개', sparkle: '반짝임' })) ids[k] = (await partNamed(name))?.id;

await step('아이콘을 칸에 맞춰 크게 그리고, 다 그린 뒤 그린 기준을 알린다', async () => {
  const p = await paperNow();
  assert.ok(p.zoom > 5, `64×64 아이콘이 크게 보인다(확대 ${p.zoom})`);
  assert.ok(p.width <= p.stage.width && p.height <= p.stage.height, '그림 전체가 칸에 들어온다');
  const t = events.filter((e) => e.event === 'rendered').at(-1).token;
  assert.match(t, /^t\d+$/);
  const svg = await plugin(`(() => { const s = document.querySelector('#paper svg'); return { scripts: s.querySelectorAll('script').length, overlayInside: !!s.querySelector('#overlay'), ids: [...s.querySelectorAll('[id]')].map((e) => e.id) }; })()`);
  assert.equal(svg.overlayInside, false, '겹쳐 보기는 그림 SVG 밖에 있다');
  assert.ok(svg.ids.includes(ids.flameIn));
  await shot('icon-light.png');
});

await step('누르면 맨 바깥 묶음부터 고르고, 같은 곳을 다시 누르면 안쪽으로 들어간다(묶음 안 부품)', async () => {
  await tool('Select');
  await clickDrawing(30.2, 48.5);
  await waitFor(async () => /Selected group[\s\S]*불꽃 \(/.test(await sideText()), '불꽃 묶음을 고름');
  let s = await share();
  assert.equal(s.payload.kind, 'part');
  assert.equal(s.payload.part, ids.flame);
  assert.deepEqual(s.payload.groups, []);
  await clickDrawing(30.2, 48.5);
  await waitFor(async () => /Selected part[\s\S]*안쪽 불꽃 \(/.test(await sideText()), '안쪽 불꽃을 고름');
  s = await share('이것만 빨갛게');
  assert.equal(s.payload.part, ids.flameIn);
  assert.deepEqual(s.payload.groups, [ids.flame]);
  assert.deepEqual(s.records, [ids.flameIn, ids.flame]);
  assert.equal(s.said, '이것만 빨갛게');
  assert.equal(s.role, 'change');
  assert.equal(s.base, s.payload.rev);
  assert.deepEqual(Object.keys(s.payload).sort(), ['format', 'groups', 'kind', 'labels', 'part', 'rev'].sort());
  assert.equal(s.payload.format, 'aic.svg/selection-1');
  assert.equal(s.payload.labels[ids.flameIn], '안쪽 불꽃(path)');
  assert.equal(s.payload.labels[ids.flame], '불꽃(group)');
  // 논리의 선택 설명이 같은 내용을 읽는다
  const d = runner.call(svgPlugin, 'describeSelection', [await snapNow(cur), { selection: s.payload }]);
  assert.match(d.text, new RegExp(`Part pointed at: \\(${ids.flameIn}\\)`));
  assert.match(d.text, new RegExp(`Groups around it \\(nearest first\\): \\(${ids.flame}\\)`));
  // 맨 위 부품은 한 번에 고른다
  await clickDrawing(32, 24);
  await waitFor(async () => /Selected part[\s\S]*창문 \(/.test(await sideText()), '창문을 고름');
  s = await share();
  assert.equal(s.payload.part, ids.window);
  assert.deepEqual(s.records, [ids.window]);
});

await step('여럿 고르기: Shift 를 누른 채 누르면 더하고 빼며, 함께 보내고 함께 끌어 옮긴다', async () => {
  const SHIFT = { modifiers: 8 };
  const shiftClick = async (x, y) => { const q = await toPage(x, y); await mouse('mouseMoved', q, { buttons: 0 }); await mouse('mousePressed', q, SHIFT); await mouse('mouseReleased', q, SHIFT); await sleep(80); };
  const marks = () => plugin(`document.querySelectorAll('#overlay .ov-sel').length`);
  await tool('Select');
  await clickDrawing(32, 24);
  await waitFor(async () => /Selected part[\s\S]*창문 \(/.test(await sideText()), '창문을 고름');
  await shiftClick(30.2, 48.5);
  await waitFor(async () => /2 parts selected together/.test(await sideText()), '창문과 불꽃 묶음을 함께 고름');
  assert.equal(await marks(), 2, '고른 부품마다 테두리를 그린다');
  // 빈 곳을 Shift 로 눌러도 고른 것을 풀지 않는다
  await shiftClick(3, 3);
  assert.match(await sideText(), /2 parts selected together/);
  const s = await share('이 둘을 같은 색으로');
  assert.equal(s.payload.kind, 'parts');
  assert.deepEqual(s.payload.parts, [ids.window, ids.flame]);
  assert.deepEqual(s.records, [ids.window, ids.flame]);
  assert.deepEqual(Object.keys(s.payload).sort(), ['format', 'kind', 'labels', 'parts', 'rev'].sort());
  const d = runner.call(svgPlugin, 'describeSelection', [await snapNow(cur), { selection: s.payload }]);
  assert.deepEqual(d.targets, [ids.window, ids.flame]);
  assert.match(d.text, /2 parts pointed at together/);
  await shot('multi-select.png');
  // 함께 끌어 옮긴다. 고른 것 가운데 하나를 끌면 모두가 같은 거리만큼 옮겨지고 조작 한 번에 담긴다
  await tool('Move parts');
  const w0 = await partNamed('창문');
  const f0 = await partNamed('불꽃');
  const z = (await paperNow()).zoom;
  const from = await toPage(32, 24);
  const before = callCount('applyOperation');
  await dragPage(from, { x: from.x + 30, y: from.y + 18 });
  const op = await applied(before);
  assert.deepEqual(op.steps.map((x) => [x.op, x.input.part]), [['part.place', ids.window], ['part.place', ids.flame]]);
  for (const st of op.steps) {
    close(st.input.move[0], 30 / z, 0.002, 'move x');
    close(st.input.move[1], 18 / z, 0.002, 'move y');
  }
  await waitFor(async () => (await partNamed('창문')).place.move[0] !== 0, '옮김이 저장됨');
  const w1 = await partNamed('창문');
  const f1 = await partNamed('불꽃');
  close(w1.box.x - w0.box.x, 30 / z, 0.01, '창문이 옮겨진 x');
  close(f1.box.y - f0.box.y, 18 / z, 0.01, '불꽃이 옮겨진 y');
  assert.match(await sideText(), /2 parts selected together/, '옮긴 뒤에도 고른 것을 지킨다');
  // 다음 단계가 처음 위치에서 시작하게 되돌려 놓는다
  ok(await cur.apply(cur.human, await cur.latest(), [{ op: 'part.place', input: { part: ids.window, move: [0, 0] } }, { op: 'part.place', input: { part: ids.flame, move: [0, 0] } }]));
  await changed();
  // 고른 것을 Shift 로 다시 누르면 뺀다. 하나만 남으면 하나를 고른 것과 같다
  await tool('Select');
  await shiftClick(32, 24);
  await waitFor(async () => /Selected group[\s\S]*불꽃 \(/.test(await sideText()), '창문을 빼고 불꽃 묶음만 남음');
  assert.equal(await marks(), 1);
  // 부품 목록에서도 Shift 로 더한다. 묶음 안의 부품을 더하면 감싼 묶음은 빠진다
  const row = async (id, extra = {}) => { const q = await pluginPoint(`document.querySelector('#side [data-part="${id}"]')`, `${id} 줄`); await mouse('mouseMoved', q, { buttons: 0 }); await mouse('mousePressed', q, extra); await mouse('mouseReleased', q, extra); await sleep(80); };
  await row(ids.body, SHIFT);
  await waitFor(async () => /2 parts selected together/.test(await sideText()), '목록에서 몸통을 더함');
  await row(ids.flameIn, SHIFT);
  await waitFor(async () => /2 parts selected together[\s\S]*2 shapes/.test(await sideText()), '안쪽 불꽃을 더하면 불꽃 묶음이 빠짐');
  assert.deepEqual((await share()).payload.parts, [ids.body, ids.flameIn]);
  assert.equal(await plugin(`document.querySelectorAll('#side [role="treeitem"][aria-selected="true"]').length`), 2);
});

await step('영역과 점: 위치가 그림 단위이고, 확대하고 이동한 뒤에도 같다', async () => {
  const expectedParts = async (r) => (await screen()).parts.filter((p) => p.kind === 'shape' && p.box && p.box.x < r.x + r.w && p.box.x + p.box.w > r.x && p.box.y < r.y + r.h && p.box.y + p.box.h > r.y).map((p) => p.id);
  await dragPage(await toPage(8, 8), await toPage(40, 30));
  let s = await share();
  assert.equal(s.payload.kind, 'area');
  for (const [k, v] of Object.entries({ x: 8, y: 8, w: 32, h: 22 })) close(s.payload.area[k], v, 0.11, `영역 ${k}`);
  assert.deepEqual(s.payload.parts, await expectedParts(s.payload.area));
  assert.deepEqual(s.records, s.payload.parts);
  // 확대 두 번, 화면 이동 도구로 옮긴 뒤 같은 그림 위치를 다시 끈다
  const z0 = (await paperNow()).zoom;
  await clickButton('+');
  await clickButton('+');
  const before = await paperNow();
  close(before.zoom, z0 * 1.5625, 0.01, '확대');
  await tool('Pan');
  const c = { x: before.stage.left + before.stage.width / 2, y: before.stage.top + before.stage.height / 2 };
  await dragPage(c, { x: c.x + 130, y: c.y + 70 });
  const after = await paperNow();
  close(after.zoom, before.zoom, 0.0001, '이동은 확대를 바꾸지 않는다');
  close(after.left - before.left, 130, 1, '이동 x');
  close(after.top - before.top, 70, 1, '이동 y');
  await tool('Select');
  await dragPage(await toPage(12, 20), await toPage(30, 36));
  s = await share();
  for (const [k, v] of Object.entries({ x: 12, y: 20, w: 18, h: 16 })) close(s.payload.area[k], v, 0.11, `확대 뒤 영역 ${k}`);
  // 점: 창문 가운데. 그곳의 도형은 맨 위부터 창문, 창문 테두리, 몸통이다
  await tool('Point');
  await clickDrawing(32, 24);
  s = await share();
  assert.equal(s.payload.kind, 'point');
  close(s.payload.point.x, 32, 0.11, '점 x');
  close(s.payload.point.y, 24, 0.11, '점 y');
  assert.deepEqual(s.payload.parts, [ids.window, ids.rim, ids.body]);
  const d = runner.call(svgPlugin, 'describeSelection', [await snapNow(cur), { selection: s.payload }]);
  assert.match(d.text, new RegExp(`Part drawn on top at that point now: \\(${ids.window}\\)`));
  await clickButton('Fit to screen');
  await tool('Select');
});

await step('조각 격자: 단계마다 칸의 위치와 id 가 image-quad 의 pieceRect 와 같고, 작은 칸에는 id 를 적지 않는다', async () => {
  const c = (await screen()).canvas;
  const g = makeGrid(c.width, c.height, c.minPieceSide);
  assert.equal(g.depth, c.depth);
  await plugin(`(() => { const b = document.querySelector('#bar input[type=checkbox]'); b.click(); return true; })()`);
  for (let level = 0; level <= c.depth; level += 1) {
    await plugin(`(() => { const r = document.getElementById('gridRange'); r.value = '${level}'; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const marks = await plugin(`(() => { const p = document.getElementById('paper'); const left = parseFloat(p.style.left), top = parseFloat(p.style.top); const z = parseFloat(p.style.width) / ${c.width}; const lines = document.querySelector('#overlay .ov-grid').getAttribute('d'); return { z, left, top, lines, labels: [...document.querySelectorAll('#overlay text[data-piece]')].map((t) => ({ id: t.getAttribute('data-piece'), text: t.textContent, x: (Number(t.getAttribute('x')) - 3 - left) / z, y: (Number(t.getAttribute('y')) - 12 - top) / z })) }; })()`);
    const n = 2 ** level;
    // 선: 세로 n+1 개, 가로 n+1 개가 조각 경계에 있다
    const xs = [...marks.lines.matchAll(/M([\d.-]+) [\d.-]+V/g)].map((m) => (Number(m[1]) - marks.left) / marks.z);
    assert.equal(xs.length, n + 1);
    xs.forEach((x, i) => close(x, (i * c.width) / n, 0.01, `단계 ${level} 세로선 ${i}`));
    if (level <= 3) assert.equal(marks.labels.length, n * n, `단계 ${level} 의 조각 id 가 모두 적힌다`);
    for (const l of marks.labels) {
      const r = pieceRect(g, l.id);
      assert.ok(r, `${l.id} 는 이 그림의 조각이다`);
      assert.equal(l.text, l.id);
      close(l.x, r.x, 0.01, `${l.id} x`);
      close(l.y, r.y, 0.01, `${l.id} y`);
    }
  }
  await shot('icon-grid.png');
  await plugin(`(() => { const r = document.getElementById('gridRange'); r.value = '1'; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
});

await step('옮기기: 맨 위 부품은 끈 거리를 그림 단위로 더한 move 를 보낸다', async () => {
  await tool('Move parts');
  const p0 = await partNamed('몸통');
  const z = (await paperNow()).zoom;
  const from = await toPage(26, 30);
  const before = callCount('applyOperation');
  // 끄는 동안은 보내는 칸을 숨기고(그림을 가리지 않게), 놓으면 다시 보인다
  const talkShown = () => plugin(`(() => { const e = document.getElementById('talkBar'); return !e.hidden && getComputedStyle(e).visibility === 'visible'; })()`);
  const to = { x: from.x + 40, y: from.y + 24 };
  await mouse('mouseMoved', from, { buttons: 0 });
  await mouse('mousePressed', from);
  for (let i = 1; i <= 4; i += 1) await mouse('mouseMoved', { x: from.x + (40 * i) / 8, y: from.y + (24 * i) / 8 });
  assert.equal(await talkShown(), false, '끄는 동안 보내는 칸을 숨긴다');
  for (let i = 5; i <= 8; i += 1) await mouse('mouseMoved', { x: from.x + (40 * i) / 8, y: from.y + (24 * i) / 8 });
  await mouse('mouseReleased', to);
  await sleep(100);
  const op = await applied(before);
  await waitFor(talkShown, '놓으면 보내는 칸이 다시 보임');
  const dx = 40 / z, dy = 24 / z;
  assert.equal(op.steps.length, 1);
  assert.equal(op.steps[0].op, 'part.place');
  assert.equal(op.steps[0].input.part, ids.body);
  close(op.steps[0].input.move[0], dx, 0.002, 'move x');
  close(op.steps[0].input.move[1], dy, 0.002, 'move y');
  await waitFor(async () => (await partNamed('몸통')).place.move[0] !== 0, '옮김이 저장됨');
  const p1 = await partNamed('몸통');
  close(p1.box.x - p0.box.x, dx, 0.01, '그림에서 옮긴 x');
  close(p1.box.y - p0.box.y, dy, 0.01, '그림에서 옮긴 y');
});

await step('옮기기: 돌리고 가로세로 다르게 키운 묶음 안의 부품은 감싼 묶음의 배치를 거꾸로 적용한 move 를 보낸다', async () => {
  // AI 가 불꽃 묶음을 30도 돌리고 가로 1.5, 세로 0.8 로 키웠다고 하자
  ok(await cur.apply(cur.human, await cur.latest(), [{ op: 'part.place', input: { part: ids.flame, rotate: 30, scale: [1.5, 0.8] } }]));
  await changed();
  // 목록에서 안쪽 불꽃을 고른다
  await clickAt(await pluginPoint(`document.querySelector('.tree [data-part="${ids.flameIn}"]')`, '목록의 안쪽 불꽃'));
  await waitFor(async () => /Selected part[\s\S]*안쪽 불꽃 \(/.test(await sideText()), '안쪽 불꽃을 고름');
  // 안쪽 불꽃 도형 안의 한 점(도형 자신의 위치 32, 48)을 화면 위치로 바꿔 누른다
  const f = await framePos();
  const at = await plugin(`(() => { const e = document.getElementById(${JSON.stringify(ids.flameIn)}); const q = new DOMPoint(32, 48).matrixTransform(e.getScreenCTM()); return { x: q.x, y: q.y }; })()`);
  const from = { x: f.x + at.x, y: f.y + at.y };
  const p0 = await partNamed('안쪽 불꽃');
  const z = (await paperNow()).zoom;
  const before = callCount('applyOperation');
  await dragPage(from, { x: from.x + 30, y: from.y - 18 });
  const op = await applied(before);
  const dx = 30 / z, dy = -18 / z;
  // 기대값: 묶음의 선형 부분 A = R(30도) S(1.5, 0.8) 의 역행렬을 끈 거리에 곱한다
  const t = (30 * Math.PI) / 180;
  const A = [Math.cos(t) * 1.5, Math.sin(t) * 1.5, -Math.sin(t) * 0.8, Math.cos(t) * 0.8];
  const det = A[0] * A[3] - A[1] * A[2];
  const ex = (A[3] * dx - A[2] * dy) / det, ey = (-A[1] * dx + A[0] * dy) / det;
  assert.equal(op.steps[0].input.part, ids.flameIn);
  close(op.steps[0].input.move[0], p0.place.move[0] + ex, 0.002, 'move x');
  close(op.steps[0].input.move[1], p0.place.move[1] + ey, 0.002, 'move y');
  assert.ok(Math.abs(ex - dx) > 1, '그림에서 끈 거리와 move 값이 다르다');
  await waitFor(async () => (await partNamed('안쪽 불꽃')).place.move[0] !== p0.place.move[0], '옮김이 저장됨');
  const p1 = await partNamed('안쪽 불꽃');
  close(p1.box.x - p0.box.x, dx, 0.02, '그림에서 옮긴 x');
  close(p1.box.y - p0.box.y, dy, 0.02, '그림에서 옮긴 y');
  await shot('icon-moved.png');
});

await step('색: 고른 도형의 채움을 바꾸고, 묶음을 고르면 색 칸을 끈다. 틀린 색은 논리의 거절 문장을 그대로 보인다', async () => {
  await tool('Select');
  await clickDrawing(32, 24);
  await waitFor(async () => /Selected part[\s\S]*창문 \(/.test(await sideText()), '창문을 고름');
  let before = callCount('applyOperation');
  await plugin(`(() => { const e = document.querySelector('[aria-label="Choose fill color"]'); e.value = '#ff0000'; e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  let op = await applied(before);
  assert.deepEqual(op.steps, [{ op: 'part.set', input: { part: ids.window, fill: '#ff0000' } }]);
  await waitFor(async () => (await partNamed('창문')).fill === '#ff0000', '색이 저장됨');
  await waitFor(() => plugin(`document.getElementById(${JSON.stringify(ids.window)}).getAttribute('fill') === '#ff0000'`), '다시 그린 그림의 색');
  // 옆 칸에서 선 색을 적어 바꾼다
  before = callCount('applyOperation');
  await setField('Stroke color', '#00ff00');
  await clickButton('Change color');
  op = await applied(before);
  assert.deepEqual(op.steps, [{ op: 'part.set', input: { part: ids.window, stroke: '#00ff00' } }]);
  // 틀린 색: 논리가 거절하고 그 문장이 그대로 보인다
  await waitFor(async () => (await partNamed('창문')).stroke === '#00ff00', '선 색이 저장됨');
  await sleep(150);
  before = callCount('applyOperation');
  await setField('Fill color', 'red');
  await clickButton('Change color');
  await applied(before);
  const toast = await waitFor(() => plugin(`(() => { const t = document.getElementById('toast'); return !t.hidden && t.classList.contains('bad') ? t.textContent : null; })()`), '거절 문장');
  assert.match(toast, /Color names \(like red\) are not accepted/);
  // 묶음을 고르면 색 칸이 꺼진다
  await clickAt(await pluginPoint(`document.querySelector('.tree [data-part="${ids.sparkle}"]')`, '목록의 반짝임'));
  await waitFor(async () => /Selected group[\s\S]*반짝임 \(/.test(await sideText()), '반짝임 묶음을 고름');
  const off = await plugin(`(() => { const f = document.querySelector('[aria-label="Choose fill color"]'); return { disabled: f.disabled, title: f.title, colorSection: !document.querySelector('[data-sec=color]').hidden }; })()`);
  assert.equal(off.disabled, true);
  assert.match(off.title, /Groups have no color/);
  assert.equal(off.colorSection, false);
});

await step('이름 붙여 남기기: 부품은 part.set 의 name, 영역과 점은 이름표 node 를 남기고 겹쳐 보기와 node 목록에 보인다', async () => {
  await clickDrawing(32, 24);
  await waitFor(async () => /Selected part[\s\S]*창문 \(/.test(await sideText()), '창문을 고름');
  let before = callCount('applyOperation');
  await setField('Name to keep', '둥근 창');
  await clickButton('Name and keep');
  let op = await applied(before);
  assert.deepEqual(op.steps, [{ op: 'part.set', input: { part: ids.window, name: '둥근 창' } }]);
  await waitFor(async () => /Selected part[\s\S]*둥근 창 \(/.test(await sideText()), '새 이름');
  // 영역
  await dragPage(await toPage(4, 4), await toPage(20, 20));
  await waitFor(async () => /Selected area/.test(await sideText()), '영역을 고름');
  before = callCount('applyOperation');
  await setField('Name to keep', '반짝이는 곳');
  await clickButton('Name and keep');
  op = await applied(before);
  assert.equal(op.steps[0].op, 'node.add');
  assert.equal(op.steps[0].input.name, '반짝이는 곳');
  assert.equal(op.steps[0].input.use, 'label');
  for (const [k, v] of Object.entries({ x: 4, y: 4, w: 16, h: 16 })) close(op.steps[0].input.region[k], v, 0.11, `region ${k}`);
  // 점
  await tool('Point');
  await clickDrawing(52, 50);
  await waitFor(async () => /Selected point/.test(await sideText()), '점을 고름');
  before = callCount('applyOperation');
  await setField('Name to keep', '오른쪽 날개 끝');
  await clickButton('Name and keep');
  op = await applied(before);
  assert.equal(op.steps[0].op, 'node.add');
  close(op.steps[0].input.point.x, 52, 0.11);
  close(op.steps[0].input.point.y, 50, 0.11);
  await waitFor(async () => (await screen()).nodes.length === 2, 'node 둘');
  // AI 가 목표 모양 node 를 하나 남겼다고 하자
  ok(await cur.apply(cur.human, await cur.latest(), [{ op: 'node.add', input: { name: '불꽃을 늘릴 곳', use: 'goal', region: { x: 20, y: 44, w: 24, h: 18 } } }]));
  await changed();
  const marks = await plugin(`[...document.querySelectorAll('#overlay .ov-node')].map((e) => e.getAttribute('class'))`);
  assert.equal(marks.filter((c) => /label/.test(c)).length, 2);
  assert.equal(marks.filter((c) => /goal/.test(c)).length, 1);
  const names = await plugin(`[...document.querySelectorAll('#overlay .ov-name')].map((e) => e.textContent)`);
  for (const n of ['반짝이는 곳', '오른쪽 날개 끝', '불꽃을 늘릴 곳']) assert.ok(names.includes(n), `${n} 이름이 겹쳐 보기에 있다`);
  assert.match(await sideText(), /Nodes \(3\)[\s\S]*Label 반짝이는 곳[\s\S]*Target shape 불꽃을 늘릴 곳/);
  await tool('Select');
  await clickButton('Fit to screen');
  await shot('icon-nodes.png');
});

await step('바뀜(change) 뒤에도 확대, 이동, 고른 것, 격자 단계를 지키고, 고른 부품이 지워지면 고른 것을 푼다', async () => {
  await clickButton('+');
  await clickDrawing(32, 24);
  await waitFor(async () => /Selected part[\s\S]*둥근 창 \(/.test(await sideText()), '창문을 고름');
  const p0 = await paperNow();
  const grid0 = await plugin(`document.getElementById('gridRange').value`);
  ok(await cur.apply(cur.human, await cur.latest(), [{ op: 'part.set', input: { part: ids.fin, fill: '#000000' } }]));
  await changed();
  const p1 = await paperNow();
  assert.equal(p1.style, p0.style, '확대와 이동이 그대로다');
  assert.equal(await plugin(`document.getElementById('gridRange').value`), grid0);
  assert.match(await sideText(), /Selected part[\s\S]*둥근 창 \(/);
  const s = await share();
  assert.equal(s.payload.part, ids.window);
  assert.equal(s.payload.rev, await cur.latest(), '보낼 때의 기준은 지금 그린 revision 이다');
  ok(await cur.apply(cur.human, await cur.latest(), [{ op: 'part.remove', input: { part: ids.window } }]));
  await changed();
  assert.match(await sideText(), /^Picture[\s\S]*Selection\n/);
  assert.equal(await plugin(`document.querySelectorAll('#overlay .ov-sel').length`), 0);
  await clickButton('Fit to screen');
});

await step('저장: 코어가 svg 출력을 밝히지 않으면 끄고 이유를 보이며, 밝히면 켜고 saveOutput 에 format svg 를 보낸다', async () => {
  let b = await buttonState('Save as SVG file');
  assert.equal(b.disabled, true);
  await clickButton('Save');
  assert.match(await plugin(`document.getElementById('bar').innerText`), /This core version cannot save SVG files yet/);
  capsNow = { ...capsNow, output: ['html', 'svg'] };
  const r0 = rendered();
  await send('Page.reload');
  await waitFor(() => rendered() > r0, '다시 연 화면', 15000);
  await waitFor(async () => (await buttonState('Save as SVG file'))?.disabled === false, '켜진 저장 버튼');
  b = await buttonState('Save as SVG file');
  assert.equal(b.title, 'Saves the picture as it is now as an SVG file');
  await clickButton('Save');
  await clickButton('Save as SVG file');
  assert.equal(await plugin(`document.querySelector('[aria-label="Save menu"]').hidden`), true, '저장을 누르면 메뉴를 닫는다');
  const save = await waitFor(() => lastCall('saveOutput'), 'saveOutput');
  assert.deepEqual(save.params, { base: await cur.latest(), format: 'svg' });
  await waitFor(() => savedFile && fs.existsSync(savedFile), '저장한 파일');
  const text = fs.readFileSync(savedFile, 'utf8');
  assert.match(text, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="64" height="64"/);
  assert.doesNotMatch(text, /ov-|data-piece|<script/);
  capsNow = { ...capsNow, output: ['html'] };
});

await step('mark pen: real drags and clicks draw marks on their own layer, the marks go with setPick and shareSelection, stay on the picture place when zooming, and are not in the saved SVG', async () => {
  capsNow = { ...capsNow, output: ['html', 'svg'], conceptPick: true };
  const r0 = rendered();
  await send('Page.reload');
  await waitFor(() => rendered() > r0, '다시 연 화면', 15000);
  await sleep(200);
  const keyPress = async (key, code, vk) => { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk }); await sleep(120); };
  const layerMarks = () => plugin(`document.querySelectorAll('[data-mark-pen="layer"] [data-mark]').length`);
  const ops0 = callCount('applyOperation');
  const picks0 = callCount('setPick');
  await clickButton('Mark pen');
  await waitFor(() => plugin(`document.querySelector('[data-mark-pen="layer"]').getAttribute('data-on') === 'true' && !document.querySelector('[data-mark-pen="panel"]').hidden`), 'the pen is on and its window is open');
  await clickButton('magenta');
  await shot('svg-mark-pen-window.png');
  // a closed ring drawn around the middle of the rocket
  const ring = [[22, 30], [42, 30], [42, 46], [22, 46], [22, 30.4]];
  const pts = [];
  for (const p of ring) pts.push(await toPage(p[0], p[1]));
  await mouse('mouseMoved', pts[0], { buttons: 0 });
  await mouse('mousePressed', pts[0]);
  for (let s = 1; s < pts.length; s += 1) for (let i = 1; i <= 8; i += 1) await mouse('mouseMoved', { x: pts[s - 1].x + ((pts[s].x - pts[s - 1].x) * i) / 8, y: pts[s - 1].y + ((pts[s].y - pts[s - 1].y) * i) / 8 });
  await mouse('mouseReleased', pts[pts.length - 1]);
  await sleep(150);
  const pick = (await waitFor(() => callCount('setPick') > picks0 && lastCall('setPick'), 'setPick with the mark')).params;
  const m = pick.payload.marks[0];
  assert.deepEqual([pick.payload.kind, m.kind, m.color, m.colorName, m.closed], ['marks', 'pen', '#ae3ec9', 'magenta', true]);
  assert.ok(m.points.length >= 4 && m.points.length <= 8, JSON.stringify(m.points));
  assert.ok(m.over?.parts?.length > 0, 'the shapes under the ring go with it');
  await shot('svg-mark-pen-stroke.png');
  // a line of three clicks and Enter, after opening the folded window again
  await clickButton('Mark pen');
  await clickButton('Lines');
  await clickDrawing(8, 8);
  await clickDrawing(20, 8);
  await clickDrawing(20, 16);
  await keyPress('Enter', 'Enter', 13);
  await waitFor(async () => (await layerMarks()) === 2, 'the second mark');
  // the mark sits on the same picture place before and after zooming
  const drawnBox = () => plugin(`(() => { const r = document.querySelector('[data-mark="2"] [data-mark-line]').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
  const same = async (what) => {
    const g = await drawnBox();
    const p = await paperNow();
    const w = { x: p.left + 8 * p.zoom, y: p.top + 8 * p.zoom, w: 12 * p.zoom, h: 8 * p.zoom };
    for (const k of ['x', 'y', 'w', 'h']) close(g[k], w[k], 2, `${what} ${k}`);
  };
  await same('before zooming');
  await clickButton('Zoom in');
  await clickButton('Zoom in');
  await sleep(200);
  await same('after zooming');
  await shot('svg-mark-pen-zoomed.png');
  // Esc turns the pen off; the send box shows the marks and sends them with the words
  await keyPress('Escape', 'Escape', 27);
  await waitFor(async () => /2 marks: 1 magenta, 2 magenta/.test(await plugin(`document.getElementById('talkBar').innerText`)), 'the send box with the marks');
  const sent = await share('mark 1 is the part to make wider');
  assert.deepEqual([sent.payload.kind, sent.payload.marks.length, sent.said], ['marks', 2, 'mark 1 is the part to make wider']);
  // the saved SVG has no marks in it
  await clickButton('Save');
  await clickButton('Save as SVG file');
  const save = await waitFor(() => lastCall('saveOutput'), 'saveOutput');
  assert.deepEqual(save.params, { base: await cur.latest(), format: 'svg' });
  await waitFor(() => savedFile && fs.existsSync(savedFile), 'the saved file');
  assert.doesNotMatch(fs.readFileSync(savedFile, 'utf8'), /#ae3ec9|data-mark|mp-layer/);
  assert.equal(callCount('applyOperation'), ops0, 'drawing and sending marks sent no operation');
  await clickButton('Clear marks', `document.getElementById('talkBar')`);
  await waitFor(async () => (await layerMarks()) === 0, 'marks cleared');
  const { conceptPick, ...rest } = capsNow;
  capsNow = { ...rest, output: ['html'] };
  const r1 = rendered();
  await send('Page.reload');
  await waitFor(() => rendered() > r1, '다시 연 화면', 15000);
});

await step('편집 권한이 없으면 조작 버튼을 끈다', async () => {
  capsNow = { ...capsNow, edit: false, conceptSelection: false };
  const r0 = rendered();
  await send('Page.reload');
  await waitFor(() => rendered() > r0, '다시 연 화면', 15000);
  await waitFor(async () => (await buttonState('Move parts'))?.disabled === true, '꺼진 옮기기');
  assert.match(await plugin(`document.getElementById('bar').innerText`), /View only/, '옆 칸을 닫아 두어도 보기만 하는 화면인 것을 안다');
  await clickButton('Parts and info');
  await sleep(200);
  await clickDrawing(32, 40);
  await waitFor(async () => /Selected part/.test(await sideText()), '몸통을 고름');
  const st = await plugin(`(() => ({ name: !document.querySelector('[data-sec=name]').hidden, color: document.querySelector('[aria-label="Choose fill color"]').disabled, share: document.getElementById('talkBar').hidden && ![...document.querySelectorAll('button')].some((x) => x.textContent === 'Send to AI'), note: document.getElementById('side').innerText }))()`);
  assert.equal(st.name, false, '이름 붙여 남기기를 숨긴다');
  assert.equal(st.color, true);
  assert.equal(st.share, true, '보낼 수 없는 화면에서는 보내는 칸을 띄우지 않는다');
  assert.match(st.note, /This is a view-only screen/);
  capsNow = { edit: true, selection: true, conceptSelection: true, output: ['html'] };
  const r1 = rendered();
  await send('Page.reload');
  await waitFor(() => rendered() > r1, '다시 연 화면', 15000);
});

await step('복잡한 샘플(512×512, 부품 52개)도 한눈에 들어오게 그린다', async () => {
  cur = wScene;
  await changed();
  await waitFor(() => plugin(`document.querySelectorAll('#paper svg [id]').length === 52`), '고양이 마당을 그림');
  const p = await paperNow();
  assert.ok(p.width <= p.stage.width + 0.5 && p.height <= p.stage.height + 0.5, `512 그림이 칸에 들어온다(${p.width}×${p.height}, 칸 ${p.stage.width}×${p.stage.height})`);
  assert.ok(p.zoom > 0.5 && p.zoom < 3, `확대 ${p.zoom}`);
  await plugin(`(() => { const r = document.getElementById('gridRange'); r.value = '2'; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await clickDrawing(74, 180);
  await shot('scene-light.png');
});

await step('어두운 화면과 좁은 폭(700px)에서도 읽힌다', async () => {
  darkMode = true;
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  for (const s of sessions) await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, s).catch(() => {});
  await sleep(300);
  const bg = await plugin(`getComputedStyle(document.body).backgroundColor`);
  assert.equal(bg, 'rgb(25, 27, 30)', '어두운 배경');
  await shot('scene-dark.png');
  cur = wIcon;
  await changed();
  await shot('icon-dark.png');
  await send('Emulation.setDeviceMetricsOverride', { width: 700, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(400);
  const narrow = await plugin(`(() => { const s = document.getElementById('stage').getBoundingClientRect(); const a = document.getElementById('side').getBoundingClientRect(); return { stageW: s.width, sideTop: a.top, stageBottom: s.bottom, scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth }; })()`);
  assert.ok(narrow.sideTop >= narrow.stageBottom, '좁으면 옆 칸이 그림 아래로 간다');
  assert.ok(narrow.scrollW <= narrow.clientW, '옆으로 넘치지 않는다');
  await shot('icon-dark-700.png');
  darkMode = false;
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  for (const s of sessions) await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }, s).catch(() => {});
  await sleep(300);
  await shot('icon-light-700.png');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
});

await step('한국어: 호스트가 language ko 를 주면 화면 글이 한국어이고, 700px 폭에서도 위쪽 줄이 창 안에 들어온다', async () => {
  capsNow = { ...capsNow, language: 'ko' };
  const r0 = rendered();
  await send('Page.reload');
  await waitFor(() => rendered() > r0, '다시 연 화면', 15000);
  await waitFor(() => plugin(`document.documentElement.lang === 'ko' && !!document.querySelector('#bar [aria-label="고르기"]')`), '한국어 위쪽 줄');
  const labels = await plugin(`(() => ({ stage: document.getElementById('stage').getAttribute('aria-label'), talk: document.getElementById('talkBar').getAttribute('aria-label'), side: document.getElementById('side').getAttribute('aria-label'), bar: [...document.querySelectorAll('#bar button[aria-label]')].map((b) => b.getAttribute('aria-label')) }))()`);
  assert.deepEqual([labels.stage, labels.talk, labels.side], ['그림', '고른 것을 AI 에게 보내기', '부품과 정보']);
  for (const name of ['고르기', '점', '부품 옮기기', '화면 이동', '화면에 맞춤', '보기', '저장', '도구 설명', '부품과 정보']) assert.ok(labels.bar.includes(name), `${name} 버튼`);
  await clickDrawing(32, 40);
  await waitFor(() => plugin(`!document.getElementById('talkBar').hidden`), '보내는 칸이 뜸');
  const talk = await plugin(`(() => { const t = document.getElementById('talkBar'); return { text: t.innerText, send: [...t.querySelectorAll('button')].some((b) => b.textContent === 'AI 에게 보내기'), placeholder: t.querySelector('input').placeholder }; })()`);
  assert.equal(talk.send, true, '보내기 버튼이 한국어다');
  assert.match(talk.text, /^고른 것: /);
  assert.equal(talk.placeholder, '예: 이것만 빨갛게. 비워 두고 보내도 됩니다');
  const s = await (async () => { const before = callCount('shareSelection'); await clickButton('AI 에게 보내기'); return (await waitFor(() => callCount('shareSelection') > before && lastCall('shareSelection'), 'shareSelection')).params; })();
  assert.ok(Object.values(s.payload.labels).every((l) => /\((rectangle|circle|ellipse|line|polygon|path|group)\)$|^(rectangle|circle|ellipse|line|polygon|path|group)$/.test(l)), 'AI 에게 가는 낱말은 영어다');
  await shot('icon-ko.png');
  // 좁은 폭: 위쪽 줄이 창을 넘지 않고, 줄의 버튼이 모두 창 안에 있다
  await send('Emulation.setDeviceMetricsOverride', { width: 700, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(400);
  const narrow = await plugin(`(() => { const b = document.getElementById('bar').getBoundingClientRect(); const vw = document.documentElement.clientWidth; const out = [...document.querySelectorAll('#bar > *')].filter((e) => !e.hidden).map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && (r.left < -0.5 || r.right > vw + 0.5)).length; return { barH: b.height, barRight: b.right, vw, out, scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth }; })()`);
  assert.ok(narrow.barRight <= narrow.vw + 0.5, `위쪽 줄이 창 안에 있다(오른쪽 ${narrow.barRight}, 창 ${narrow.vw})`);
  assert.equal(narrow.out, 0, '위쪽 줄의 버튼이 창 밖으로 나가지 않는다');
  assert.ok(narrow.scrollW <= narrow.clientW, '옆으로 넘치지 않는다');
  assert.ok(narrow.barH <= 80, `위쪽 줄이 두 줄을 넘지 않는다(높이 ${narrow.barH})`);
  await shot('icon-ko-700.png');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  // 다음 단계를 위해 영어 화면으로 되돌린다
  capsNow = { edit: true, selection: true, conceptSelection: true, output: ['html'] };
  const r1 = rendered();
  await send('Page.reload');
  await waitFor(() => rendered() > r1, '다시 연 화면', 15000);
  await waitFor(() => plugin(`document.documentElement.lang === 'en' && !!document.querySelector('#bar [aria-label="Select"]')`), '영어 위쪽 줄');
}, { side: false });

const perf = {};
await step('부품 2,000개 그림: 그리기, 부품 목록, 누르기, 확대가 쓸 만한 시간에 끝난다', async () => {
  const s = bigState(2000);
  const proj = runner.call(svgPlugin, 'project', [s, null, []]);
  big = { ok: true, base: 'h900', body: proj.json, withOthers: proj.json, scope: proj.scopeLabel, instance: 'p1', editing: { id: 'p1', title: 'SVG Image', kind: 'concept' }, myPending: [], othersPending: [], notices: [], conflicts: [] };
  const r0 = rendered();
  const t0 = Date.now();
  pushes.push({ aic: 1, event: 'change', rev: 'h900' });
  await waitFor(() => rendered() > r0, '2,000개 그림의 rendered', 20000);
  const readAt = calls.filter((c) => c.method === 'readConcept').at(-1).at;
  const doneAt = events.filter((e) => e.event === 'rendered').at(-1).at;
  perf.drawMs = doneAt - readAt;
  perf.totalMs = Date.now() - t0;
  const dom = await plugin(`(() => ({ drawn: document.querySelectorAll('#paper svg [id]').length, rows: document.querySelectorAll('.tree .row').length, spacer: document.querySelector('.tree > div').style.height }))()`);
  assert.equal(dom.drawn, 2000);
  assert.ok(dom.rows < 60, `목록의 줄 요소는 보이는 것만 만든다(${dom.rows}개)`);
  perf.rows = dom.rows;
  perf.spacer = dom.spacer;
  // 그림 안에서 한 번 누르고, 휠로 한 번 확대하고, 목록을 끝까지 내린 시간
  const t1 = Date.now();
  const target = proj.json.parts.filter((p) => p.kind === 'shape' && p.shape === 'rect').at(-1);
  await clickDrawing(target.box.x + target.box.w / 2, target.box.y + target.box.h / 2);
  await waitFor(async () => /Selected (part|group)/.test(await sideText()), '고름');
  perf.clickMs = Date.now() - t1;
  const t2 = Date.now();
  const p = await paperNow();
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p.stage.left + 200, y: p.stage.top + 200, deltaX: 0, deltaY: -240 });
  await waitFor(async () => (await paperNow()).zoom > p.zoom, '휠 확대');
  perf.wheelMs = Date.now() - t2;
  const t3 = Date.now();
  const scrolled = await plugin(`(() => { const t = document.querySelector('.tree'); const s = performance.now(); t.scrollTop = t.scrollHeight; t.dispatchEvent(new Event('scroll')); const rows = [...document.querySelectorAll('.tree .row .pick')].map((b) => b.getAttribute('data-part')); return { ms: performance.now() - s, last: rows.at(-1) }; })()`);
  perf.scrollMs = Math.round(scrolled.ms * 10) / 10;
  perf.scrollWall = Date.now() - t3;
  assert.equal(scrolled.last, 'pt2', '목록 끝은 맨 아래에 그려진 부품이다');
  await shot('big-2000.png');
  big = null;
});

for (const r of results) console.log(r);
if (problems.length) { console.log(`브라우저 오류 ${problems.length}개:\n${problems.join('\n')}`); process.exitCode = 1; }
console.log('부품 2,000개:', JSON.stringify(perf));
// 브라우저에게 스스로 끝내라고 먼저 말한다. Windows 에서는 kill 만으로 Edge 가 남아, 다음 실행이 같은 포트의 옛 브라우저에 붙어 단계가 어긋난다
await Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]);
ws.close();
browser.kill();
server.close();
await wIcon.storage.close();
await wScene.storage.close();
setTimeout(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} process.exit(process.exitCode ?? 0); }, 400);
