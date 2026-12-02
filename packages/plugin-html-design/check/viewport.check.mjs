// 6절 화면 차이 실험. 실제 호스트와 같은 CSP 로 sandbox iframe(플러그인 화면)을 띄우고,
// 같은 샘플을 (A) 플러그인 문서 안에 shadow DOM 으로 직접, (A2) transform 상자 안에, (B) 안쪽 srcdoc iframe 으로,
// (C) blob: iframe 으로 넣어 재고, 독립 탭(390x700)과 비교한다. 결과는 html-design.md 6절에 적었다. npm test 에는 넣지 않는다.
//   node packages/plugin-html-design/check/viewport.check.mjs
// Edge 나 Chrome 이 필요하다. 다른 곳에 있으면 AIC_BROWSER 에 경로를 적는다.
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = 4431, DEBUG = 4432;
// 호스트의 플러그인 화면 정책을 그대로 읽는다. 바뀌면 이 실험도 바뀐 정책으로 돈다
const serverTs = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../core/src/host/server.ts'), 'utf8');
const PLUGIN_CSP = /const PLUGIN_CSP = "([^"]*)"/.exec(serverTs)[1];
const HOST_CSP = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src 'self'; img-src 'self' data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const W = 390, H = 700;

const SAMPLE_STYLE = `
html,body{margin:0}
body{font:16px/24px sans-serif}
header{position:fixed;top:0;left:0;right:0;height:56px;background:#222;color:#fff;z-index:2}
.hero{height:100vh;background:#ccd;padding-top:56px;box-sizing:border-box}
h1{font-size:40px;line-height:48px;margin:0}
@media (max-width:600px){h1{font-size:28px;line-height:34px}}
.more{height:1200px}`;
const SAMPLE_BODY = `<header id="hd">머리말</header><section class="hero" id="hero"><h1 id="t">같은 작품 사진과 제목을 담은 첫 화면의 조금 긴 제목</h1></section><div class="more"></div>`;

// 재는 함수. root 는 document 나 shadowRoot, scroller 는 스크롤할 대상(window 또는 요소)
const MEASURE = `
function measure(root, scroller, win) {
  const q = (s) => root.querySelector(s);
  const t = q('#t'), hd = q('#hd'), hero = q('#hero');
  const lh = parseFloat(getComputedStyle(t).lineHeight);
  const one = () => ({ headerTop: Math.round(hd.getBoundingClientRect().top), heroTop: Math.round(hero.getBoundingClientRect().top) });
  const before = one();
  const out = {
    innerWidth: win.innerWidth, innerHeight: win.innerHeight, clientWidth: win.document.documentElement.clientWidth,
    heroHeight: Math.round(hero.getBoundingClientRect().height),
    titleFont: getComputedStyle(t).fontSize, titleLines: Math.round(t.getBoundingClientRect().height / lh),
    mobileQuery: win.matchMedia('(max-width:600px)').matches,
    before,
  };
  if (scroller === win) win.scrollTo(0, 500); else scroller.scrollTop = 500;
  const after = one();
  out.afterScroll500 = after;
  out.headerRelativeToBox = after.headerTop - (scroller === win ? 0 : Math.round(scroller.getBoundingClientRect().top));
  if (scroller === win) win.scrollTo(0, 0); else scroller.scrollTop = 0;
  return out;
}`;

const AGENT = `<script>${MEASURE}
addEventListener('load', () => { parent.postMessage({ variant: document.documentElement.dataset.variant, m: measure(document, window, window) }, '*'); });
</script>`;
const sampleDoc = (variant) => `<!doctype html><html data-variant="${variant}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${SAMPLE_STYLE}</style></head><body>${SAMPLE_BODY}${AGENT}</body></html>`;

const PLUGIN = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;font:14px sans-serif}
.box{width:${W}px;height:${H}px;overflow:auto;border:0;display:block;margin:4px}
.tx{transform:translateZ(0)}
iframe.box{border:0}
</style></head><body>
<div class="box" id="a"></div>
<div class="box tx" id="a2"></div>
<iframe class="box" id="b"></iframe>
<iframe class="box" id="b2" sandbox="allow-scripts"></iframe>
<iframe class="box" id="c"></iframe>
<script>${MEASURE}
const SAMPLE_STYLE = ${JSON.stringify(SAMPLE_STYLE)};
const SAMPLE_BODY = ${JSON.stringify(SAMPLE_BODY)};
const results = { pluginViewport: { w: innerWidth, h: innerHeight } };
const done = () => parent.postMessage({ results }, '*');
for (const id of ['a', 'a2']) {
  const box = document.getElementById(id);
  const sr = box.attachShadow({ mode: 'open' });
  sr.innerHTML = '<style>' + SAMPLE_STYLE.replace(/html,body/g, ':host').replace(/body\\{/g, ':host{') + '</style>' + SAMPLE_BODY;
}
addEventListener('message', (e) => { if (e.data && e.data.variant) { results[e.data.variant] = e.data.m; } });
const AGENT = ${JSON.stringify(AGENT).replace(/<\//g, '<\\/')};
const doc = (v) => '<!doctype html><html data-variant="' + v + '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' + SAMPLE_STYLE + '</style></head><body>' + SAMPLE_BODY + AGENT + '</body></html>';
document.getElementById('b').srcdoc = doc('b');
document.getElementById('b2').srcdoc = doc('b2');
try { document.getElementById('c').src = URL.createObjectURL(new Blob([doc('c')], { type: 'text/html' })); } catch (e) { results.c = { error: String(e) }; }
setTimeout(() => {
  // 직접 넣은 것은 플러그인 iframe 의 배치가 끝난 뒤에 잰다(스크립트가 돌 때는 iframe 크기가 아직 0 일 수 있다)
  for (const id of ['a', 'a2']) { const box = document.getElementById(id); results[id] = measure(box.shadowRoot, box, window); }
  try { results.parentReadsInner = !!document.getElementById('b').contentDocument; } catch (e) { results.parentReadsInner = 'error: ' + e.message; }
  results.parentReadsInnerValue = String(document.getElementById('b').contentDocument);
  done();
}, 1500);
</script></body></html>`;

const HOST = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0} iframe{width:1000px;height:2200px;border:0}</style></head><body>
<iframe id="f" sandbox="allow-scripts" src="/plugin.html"></iframe>
<script src="/host.js"></script></body></html>`;
const HOSTJS = `window.results = null; addEventListener('message', (e) => { if (e.data && e.data.results) window.results = e.data.results; });`;

const server = http.createServer((req, res) => {
  const send = (body, csp, type = 'text/html; charset=utf-8') => { res.writeHead(200, { 'content-type': type, ...(csp ? { 'content-security-policy': csp } : {}) }); res.end(body); };
  if (req.url === '/') return send(HOST, HOST_CSP);
  if (req.url === '/host.js') return send(HOSTJS, null, 'text/javascript');
  if (req.url === '/plugin.html') return send(PLUGIN, PLUGIN_CSP);
  if (req.url === '/sample.html') return send(sampleDoc('standalone'), null);
  res.writeHead(404); res.end();
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-vp-'));
const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find((p) => fs.existsSync(p));
if (!browserPath) { console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다'); process.exit(2); }
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${tmp}`, `--remote-debugging-port=${DEBUG}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let list;
for (let i = 0; i < 100; i++) { try { list = await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json(); if (list.find((t) => t.type === 'page')) break; } catch {} await sleep(100); }
const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let id = 0; const waiting = new Map(); const logs = [];
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id); } if (m.method === 'Runtime.consoleAPICalled' || m.method === 'Log.entryAdded') logs.push(JSON.stringify(m.params).slice(0, 300)); };
const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; waiting.set(i, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result))); ws.send(JSON.stringify({ id: i, method, params })); });
const evalv = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable');

// 1) 독립 HTML 파일과 같은 조건: 탭의 viewport 를 390x700 으로
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/sample.html` });
await sleep(800);
const standalone = await evalv(`(() => { ${MEASURE}; return measure(document, window, window); })()`);

// 2) 플러그인 화면 안
await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 1000, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
let results = null;
for (let i = 0; i < 60 && !results; i++) { await sleep(100); results = await evalv('window.results'); }

console.log(JSON.stringify({ standalone, ...results }, null, 1));
console.log('logs', logs.join('\n'));
browser.kill(); server.close();
setTimeout(() => process.exit(0), 300);
