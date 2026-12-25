// 너비 400 노트의 줄이 어디서나 같은 낱말에서 나뉘는지 견준다: Edge 의 기기 배율 1, 1.5, 2.625, 저장한 HTML 을 그 배율로 연 것, 저장한 PNG.
// 그리고 800 노트의 PNG 가 화면과 같은 줄인지, 수식 안의 한글을 기기가 다른 글꼴로 그려도 같은지, 화면이 열리는 시간이 얼마인지 본다. npm test 에는
// 넣지 않는다.
//   node packages/plugin-note/check/font.check.mjs [--paragraphs 300] [--seed 수] [--scales 1,1.5,2.625] [--lines] [--window] [--auto] [--raw] [--natural]
//   node packages/plugin-note/check/font.check.mjs --times [다른 index.html]   화면이 열리는 시간만 잰다. 다른 버전의 화면을 주면 번갈아 잰다
// 화면은 ui/index.html 을 그대로 쓰고(먼저 build.mjs), 호스트는 readConcept 과 파일 저장만 답하는 작은 흉내다. 코어는 켜지 않는다.
// 문단은 정해진 문장과 수식을 정해진 차례의 난수로 섞어 만들어 돌릴 때마다 같다. 배율마다 Edge 를 하나씩 차례로 켠다(--force-device-scale-factor).
// --window 는 창이 없는 Edge(headless) 대신 보통 Edge 를 화면 밖의 창으로 켠다. --lines 는 PNG 를 빼고 화면과 HTML 만 견준다(문단을 많이 볼 때). 아래 셋은 하나씩 빼고 견준다.
// --raw 는 400 노트의 줄 맞춤(settleLines), --natural 은 PNG 의 줄 고정(freezeLines)이고, 둘은 다른 줄이 나와야 이 검사가 제 일을 하는 것이다.
// --auto 는 글자의 너비를 재는 방법(text-rendering: geometricPrecision)이다. Edge 159 에서는 빼도 줄이 달라지지 않았다. 포트는 AIC_PORT(기본 4697)와 그 다음, 임시 폴더는 AIC_CHECK_TMP 아래다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, otherwise) => { const i = process.argv.indexOf(name); return i < 0 ? otherwise : process.argv[i + 1]; };
const PORT = Number(process.env.AIC_PORT ?? 4697);
const DEBUG = PORT + 1;
const COUNT = Number(arg('--paragraphs', 300));
const AUTO = process.argv.includes('--auto');
const NATURAL = process.argv.includes('--natural');
const RAW = process.argv.includes('--raw');
const LINES_ONLY = process.argv.includes('--lines');
const TIMES = process.argv.includes('--times');
const PNG_COUNT = LINES_ONLY ? 0 : Math.min(COUNT, 160);
const SCALES = arg('--scales', '1,1.5,2.625').split(',').map(Number);
const WINDOW = process.argv.includes('--window');
const HEIGHT_SLACK = 3; // 문단 하나의 높이가 배율 사이에 다를 수 있는 px
const shots = process.env.AIC_SHOTS ?? null;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const tmp = fs.mkdtempSync(path.join(process.env.AIC_CHECK_TMP ?? os.tmpdir(), 'aic-note-font-'));
const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/microsoft-edge'].find((p) => p && fs.existsSync(p));
if (!browserPath) { console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다'); process.exit(2); }

// ---- 문단 ----
const KO = ['물이 얼 때는 부피가 커지므로 얼음의 밀도는 물보다 작습니다.', '이 식의 양변을 같은 수로 나누면 부호가 바뀌지 않습니다.', '속도는 시간에 따라 변하고, 가속도는 그 변화의 크기를 나타냅니다.', '표의 둘째 줄에서 값을 다시 읽어 보면 앞에서 구한 답과 다릅니다.', '학생이 쓴 풀이에서 "이항"을 할 때 부호를 잘못 옮겼습니다.', '온도가 25℃일 때와 80℃일 때의 압력을 견주어 봅시다.', '전하가 움직이면 자기장이 생기고(앙페르 법칙), 그 세기는 거리에 반비례합니다.', '따라서 넓이는 약 12.5㎡이고, 둘레는 14m보다 짧습니다.', '뷁, 똠방각하, 펲시처럼 드문 글자도 같은 글꼴로 그려야 합니다.', '먼저 조건을 적고, 다음에 그림을 그린 뒤, 끝으로 식을 세워 풉니다.'];
const EN = ['Water expands as it freezes, which makes the ice less dense than the water around it.', 'Check the sign before you move a term to the other side.', 'The acceleration is the rate at which the velocity changes over time.', 'A well-known counter-example shows that the converse is not true.', 'We measured 1,024 samples at 3.5 kHz (about 0.29 s) and averaged them.', 'If the discriminant is negative, there are no real roots.', '"Why does it work?" is a better question than "What is the answer?".', 'Electromagnetic induction links a changing magnetic flux to a voltage.', 'See section 4.2 for the proof; the table lists AV, To, Ty and WA pairs.', 'The institutionalization of measurement units took more than a century.'];
const MATH = ['$x^2 - 5x + 6 = 0$', '$v = v_0 + at$', '$\\frac{1}{2}mv^2$', '$\\sqrt{b^2 - 4ac}$', '$E = mc^2$', '$\\int_0^1 x^2\\,dx = \\frac{1}{3}$', '$a_n = a_1 + (n - 1)d$', '$\\Delta T = 55$', '$\\lim_{n \\to \\infty} \\left(1 + \\frac{1}{n}\\right)^n = e$', '$F = -kx$', '$\\text{압력} = \\text{힘} \\div \\text{넓이}$', '$v_{\\text{평균}} = 3$', '$\\text{이동 거리} = 12$'];
const MIXED = ['여기서 **판별식**은', 'where the *slope* is', '코드 `let x = b * b - 4 * a * c;` 는', 'the value of `Math.sqrt(d)` and', '즉,', 'so', '이때 rate constant 는', '**중요한 부분: the unit must match**', '[단원 3](https://example.org/3) 에서', 'AI가 고친 곳은'];
let seed = Number(arg('--seed', 20261225));
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
const one = (list) => list[Math.floor(rnd() * list.length)];
function paragraph() {
  // 문장을 아무 곳에서나 잘라 붙여 줄의 끝이 여러 너비에 오게 한다
  const part = (s) => { const w = s.split(' '); const from = Math.floor(rnd() * w.length * 0.6); return w.slice(from, from + 2 + Math.floor(rnd() * (w.length - from))).join(' '); };
  const out = [];
  for (let i = 3 + Math.floor(rnd() * 6); i > 0; i -= 1) { const k = rnd(); out.push(k < 0.35 ? part(one(KO)) : k < 0.65 ? part(one(EN)) : k < 0.85 ? one(MATH) : one(MIXED)); }
  return out.join(' ');
}
/** 표 둘에 하나는 열이 많고 긴 낱말이 있어 너비 400 노트에서 줄여 보인다(screen/fit.js). */
const table = (i) => { const wide = i % 26 === 5; return { id: `bk${i + 1}`, kind: 'table', columns: [{ name: '항목', type: 'text' }, { name: 'Reason', type: 'text' }, { name: '값', type: 'number' }, ...(wide ? [{ name: 'Classification', type: 'text' }, { name: 'Difference', type: 'number' }] : [])], rows: Array.from({ length: 3 }, () => [one(KO).slice(0, 8 + Math.floor(rnd() * 20)), one(EN).slice(0, 10 + Math.floor(rnd() * 30)), Math.floor(rnd() * 5000), ...(wide ? ['internationalization', Math.floor(rnd() * 90000)] : [])]), caption: one(KO) }; };
const blocks = Array.from({ length: COUNT }, (_, i) => (i % 13 === 5 ? table(i) : i % 12 === 0 ? { id: `bk${i + 1}`, kind: 'heading', level: 1 + (Math.floor(i / 12) % 3), text: `${one(KO)} ${one(EN)}` } : { id: `bk${i + 1}`, kind: 'text', text: paragraph() }));
/** 문단 다섯에 하나는 첫 낱말에 첨삭을 단다. 새 글과 번호가 글 사이에 들어가 줄이 달라진다. 표에는 고친 칸이 하나씩 있어 새 값이 칸에서 줄 하나를 차지한다. */
const marks = blocks.flatMap((b, i) => {
  if (b.kind === 'table') return [{ id: `mk${i + 1}`, block: b.id, state: 'open', kind: 'replace', anchor: { at: 'cell', row: 2, column: '값', quote: String(b.rows[1][2]) }, text: '1234' }];
  const to = b.kind === 'text' ? b.text.indexOf(' ') : -1;
  if (i % 5 !== 2 || to < 1 || /[$`*[\]]/.test(b.text.slice(0, to))) return [];
  return [{ id: `mk${i + 1}`, block: b.id, state: 'open', kind: ['replace', 'comment', 'underline', 'insert'][i % 4], where: 'after', anchor: { at: 'text', from: 0, to, quote: b.text.slice(0, to) }, text: one(KO).slice(0, 12), comment: one(EN) }];
});
/** PNG 한 장의 길이에 한도가 있어 나누어 저장한다. */
const PNG_BLOCKS = 40;
const body = (width, from, to) => ({ note: 'nt1', ...(width ? { width } : {}), title: '줄바꿈 시험 Line breaks', blocks: blocks.slice(from, to), marks: marks.filter((m) => blocks.slice(from, to).some((b) => b.id === m.block)), strokes: [], files: {}, outputs: [] });

// ---- 호스트 흉내 ----
let page = fs.readFileSync(path.join(here, '../ui/index.html'), 'utf8');
const other = TIMES && process.argv[process.argv.indexOf('--times') + 1] ? fs.readFileSync(process.argv[process.argv.indexOf('--times') + 1], 'utf8') : null;
const without = (text) => { if (!page.includes(text)) throw new Error(`화면에서 ${text} 를 찾지 못했다`); page = page.replace(text, ''); };
/** 수식의 글꼴에 없는 글자를 이 기기와 아주 다른 글꼴로 그리는 기기를 흉내 낸 화면. KaTeX 의 CSS 가 맨 끝에 적은 글꼴을 바꾼다. */
const MATH_FONT = 'KaTeX_Main,math,Times New Roman,serif';
if (!page.includes(MATH_FONT)) throw new Error(`화면에서 ${MATH_FONT} 를 찾지 못했다`);
const foreign = page.replace(MATH_FONT, 'KaTeX_Main,monospace');
if (AUTO) page = page.replace('</head>', () => '<style>.sheet.w400 .note, .sheet.w400 .note .katex { text-rendering: auto !important; }</style></head>');
if (NATURAL) without('freezeLines(s.sheet);');
if (RAW) { without('if (model.width === 400) settle();'); without('if (narrow) settleLines(note, true);'); }
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";
const HOST = `<!doctype html><meta charset="utf-8"><body style="margin:0"><script>
let concept = null; const saved = []; let frame = null; let rendered = null; let t0 = 0; const lang = new URLSearchParams(location.search).get('lang') ?? 'en';
addEventListener('message', async (e) => {
  const d = e.data; if (!d || d.aic !== 1 || e.source !== frame?.contentWindow) return;
  if (d.event === 'ready') { window.readyAt = performance.now() - t0; e.source.postMessage({ aic: 1, event: 'change' }, '*'); return; }
  if (d.event === 'rendered') { const next = ${WINDOW ? '(fn) => setTimeout(fn, 30)' /* 화면 밖의 창은 프레임을 그리지 않을 수 있다 */ : 'requestAnimationFrame'}; next(() => next(() => { window.renderedAt = performance.now() - t0; rendered = d.token; })); return; }
  if (!d.id) return;
  let result = { ok: true };
  if (d.method === 'capabilities') result = { edit: true, language: lang, files: { addFile: true, download: true } };
  if (d.method === 'readConcept') result = { base: 'r1', renderToken: concept.token, body: concept.body };
  if (d.method === 'applyOperation') result = { ok: true, revision: 'r1' };
  if (d.method === 'addFile') { const b = new Uint8Array(await d.params.data.arrayBuffer()); saved.push({ name: d.params.name, bytes: b, blob: d.params.data }); result = { ok: true, file: { id: 'file-' + saved.length } }; }
  if (d.method === 'downloadFile') result = { ok: true, fileName: 'x' };
  e.source.postMessage({ aic: 1, id: d.id, result }, '*');
});
function openNote(body, width, height, src = '/ui/index.html') {
  document.querySelector('iframe')?.remove(); saved.length = 0; rendered = null; window.readyAt = null; window.renderedAt = null;
  concept = { token: 'k' + Math.random(), body };
  frame = document.createElement('iframe'); frame.setAttribute('sandbox', 'allow-scripts'); frame.style = 'border:0;width:' + width + 'px;height:' + height + 'px';
  t0 = performance.now(); frame.src = src; document.body.append(frame);
}
/** PNG 의 줄마다 글씨가 끝나는 곳(CSS px). lines 는 [{ top, bottom, from, to }] 이고 from 에서 to 까지 본다. */
async function inkEnds(k, lines) {
  const img = await createImageBitmap(saved[k].blob); const c = new OffscreenCanvas(img.width, img.height); const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0);
  const s = 2;
  return { width: img.width, height: img.height, ends: lines.map((l) => {
    const y0 = Math.round(l.top * s), h = Math.max(1, Math.round((l.bottom - l.top) * s)), x0 = Math.round(l.from * s); const w = Math.round(l.to * s) - x0; const d = g.getImageData(x0, y0, w, h).data; let end = -1;
    for (let x = w - 1; x >= 0 && end < 0; x--) for (let y = 0; y < h; y++) { const i = (y * w + x) * 4; if (d[i] + d[i + 1] + d[i + 2] < 480) { end = (x + x0 + 1) / s; break; } }
    return end;
  }) };
}
</script>`;
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/ui/index.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP }); res.end(page); } else if (url === '/ui/foreign.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP }); res.end(foreign); } else if (url === '/ui/other.html' && other) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP }); res.end(other); } else if (url === '/host') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(HOST); } else if (url.startsWith('/saved/')) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(fs.readFileSync(path.join(tmp, path.basename(url)))); } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => { server.listen(PORT, '127.0.0.1', r); });

// ---- 브라우저 ----
async function background() {
  let info = null;
  for (let i = 0; i < 150 && !info; i += 1) { try { info = await (await fetch(`http://127.0.0.1:${DEBUG}/json/version`)).json(); } catch { await sleep(100); } }
  const ws = new WebSocket(info.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  ws.send(JSON.stringify({ id: 1, method: 'Target.createTarget', params: { url: 'about:blank', newWindow: true, background: true } }));
  await new Promise((r) => { ws.onmessage = r; });
  ws.close();
}

let current = null; // 켜 둔 브라우저. 검사가 멈추면 닫는다
async function open(scale) {
  const browser = spawn(browserPath, [...(WINDOW ? ['--window-position=-32000,-32000', '--no-startup-window', '--no-default-browser-check', '--disable-features=CalculateNativeWinOcclusion'] : ['--headless=new']), '--disable-gpu', '--no-first-run', `--force-device-scale-factor=${scale}`, '--window-size=1400,1000', `--user-data-dir=${path.join(tmp, `profile-${scale}`)}`, `--remote-debugging-port=${DEBUG}`, ...(WINDOW ? [] : ['about:blank'])], { stdio: 'ignore' });
  // 보통 Edge 의 창은 화면 밖에, 앞에 나서지 않게 연다. 숨긴 창에서는 샌드박스 안의 화면이 배치되지 않아 잴 수 없다
  if (WINDOW) await background();
  current = browser;
  let list = [];
  for (let i = 0; i < 150; i += 1) { try { list = await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json(); if (list.find((t) => t.type === 'page')) break; } catch { /* 아직 */ } await sleep(100); }
  const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let seq = 0;
  const waits = new Map();
  const problems = [];
  const send = (method, params = {}, sessionId = undefined) => new Promise((resolve, reject) => { const i = (seq += 1); waits.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result))); ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) })); });
  let rate = 1;
  let note = null; // 샌드박스 안의 화면은 다른 프로세스라 따로 붙는다
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) { waits.get(m.id)?.(m); waits.delete(m.id); return; }
    if (m.method === 'Target.attachedToTarget') { note = m.params.sessionId; for (const x of ['Runtime.enable', 'Log.enable']) send(x, {}, note).catch(() => {}); if (rate > 1) send('Emulation.setCPUThrottlingRate', { rate }, note).catch(() => {}); send('Runtime.runIfWaitingForDebugger', {}, note).catch(() => {}); return; }
    if (m.method === 'Target.detachedFromTarget' && m.params.sessionId === note) note = null;
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon/.test(m.params.entry.url ?? '')) problems.push(m.params.entry.text);
  };
  for (const x of ['Runtime.enable', 'Page.enable', 'Log.enable']) await send(x);
  await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: TIMES });
  const run = async (expression, sessionId) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const inNote = (expression) => { if (!note) throw new Error('화면의 틀이 없다'); return run(expression, note); };
  const until = async (fn, what) => { for (const end = Date.now() + 30000; Date.now() < end; await sleep(20)) { let v = null; try { v = await fn(); } catch { /* 아직 */ } if (v) return v; } throw new Error(`기다리다 끝남: ${what}`); };
  const go = async (url) => { await send('Page.navigate', { url: `http://127.0.0.1:${PORT}${url}` }); await until(() => run(`location.pathname === ${JSON.stringify(url.split('?')[0])} && document.readyState === 'complete'`), url); };
  const slow = (n) => { rate = n; };
  /** 지금 연 노트를 그릴 때까지 기다린다. 앞의 노트를 그렸다는 알림이 늦게 올 수 있어 token 을 견준다. */
  const drawn = (what) => until(() => run('rendered === concept.token'), what);
  return { send, run, inNote, slow, drawn, until, go, problems, close: async () => { await send('Browser.close').catch(() => {}); ws.close(); await new Promise((r) => { if (browser.exitCode !== null) r(); else browser.once('exit', r); }); } };
}

/** 노트 하나의 줄을 화면 코드(screen/lines.js)와 따로 잰다. 블록마다 줄의 [글자 수, 처음 글자들] 과 줄이 놓인 네모다. 수식은 조각마다 한 글자로 보고, math 는 수식으로 끝나는 줄이다. */
const LINES = `(() => {
  const note = document.querySelector('.note'); const base = note.getBoundingClientRect(); const k = base.width / note.offsetWidth; const out = [];
  for (const b of note.querySelectorAll('.nt-title, .nb:not(.nb-table), .nb-table .cap, .nb-table td, .nb-table th')) {
    const units = []; const r = document.createRange();
    const walk = document.createTreeWalker(b, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (n) => n.nodeType === 1 && n.matches('.katex-mathml') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (n.nodeType === 1) { if (n.matches('.katex-base')) { const q = n.getBoundingClientRect(); units.push(['#', q, true]); } continue; }
      if (n.parentElement.closest('.katex')) continue;
      for (let i = 0; i < n.length; i++) { if (/\\s/.test(n.data[i])) continue; r.setStart(n, i); r.setEnd(n, i + 1); const badge = n.parentElement.closest('.mk-n'); const q = badge ? badge.getBoundingClientRect() : r.getClientRects()[0]; if (q && q.width) units.push([n.data[i], q, false]); }
    }
    const lines = []; let last = null;
    for (const [c, q, math] of units) {
      const mid = (q.top + q.bottom) / 2; if (!last || (q.left < last.x - 2 * k && mid > last.mid + 6 * k)) { last = { text: '', top: 1e9, bottom: -1e9, right: 0, math: false }; lines.push(last); }
      last.text += c; last.x = q.right; /* 한 글자뿐인 줄 다음의 줄도 가린다 */ last.mid = mid; last.right = Math.max(last.right, q.right); last.math = math; if (!math) { last.top = Math.min(last.top, q.top); last.bottom = Math.max(last.bottom, q.bottom); }
    }
    // 칸의 새 값(.mk-new)은 스스로 줄 하나라 그 줄과 다음 줄은 나뉜 줄이 아니다
    const own = /^T[DH]$/.test(b.tagName) && b.querySelector('.mk-new') ? 2 : 0;
    const cell = /^T[DH]$/.test(b.tagName); const box = b.getBoundingClientRect(); const pad = cell ? 2 : 0;
    out.push({ id: cell ? b.closest('[data-block]').dataset.block + ' ' + b.parentElement.rowIndex + '행 ' + b.cellIndex + '열' : b.dataset.block ?? 'title', from: Math.max(cell ? 0 : 2, (box.left - base.left) / k + pad), to: Math.min(note.offsetWidth - 2, (box.right - base.left) / k - pad), height: +(b.getBoundingClientRect().height / k).toFixed(3), breaks: Math.max(0, lines.length - 1 - own), lines: lines.map((l) => ({ text: l.text, top: (l.top - base.top) / k, bottom: (l.bottom - base.top) / k, right: (l.right - base.left) / k, math: l.math })) });
  }
  return out;
})()`;

let failed = 0;
/** 두 그림의 줄을 견준다. 다른 문단의 수와 처음 몇 개를 적는다. */
function compare(name, a, b, bad = true) {
  const diff = a.filter((x, i) => x.lines.map((l) => l.text).join('\n') !== b[i]?.lines.map((l) => l.text).join('\n'));
  const count = (list) => list.reduce((n, x) => n + x.lines.length, 0);
  const [lines, others] = [count(a), count(b)];
  // 아무것도 그리지 않은 노트끼리는 늘 같으므로 줄의 수를 먼저 본다
  if (!lines || a.length !== b.length || a.length < COUNT) { failed += 1; console.log(`실패  ${name}: 견줄 수 없다. 문단과 칸 ${a.length}개와 ${b.length}개, 줄 ${lines}개와 ${others}개`); return -1; }
  console.log(`${diff.length ? '다름' : '같음'}  ${name}: 문단과 칸 ${a.length}개, 줄 ${lines}개${others === lines ? '' : `와 ${others}개`} 가운데 다른 문단 ${diff.length}개`);
  for (const x of diff.slice(0, 3)) { const y = b[a.indexOf(x)]; const i = x.lines.findIndex((l, n) => l.text !== y.lines[n]?.text); console.log(`      ${x.id} 줄 ${i + 1}: "${x.lines[i].text}" / "${y.lines[i]?.text}"`); }
  if (diff.length && bad) failed += 1;
  return diff.length;
}
const click = (sel) => `document.querySelector(${JSON.stringify(sel)}).click()`;
async function save(b, format, k = 0) {
  await b.inNote(click('#saveBtn'));
  await b.inNote(click(`#menu [data-save="${format}"]`));
  await b.until(() => b.run(`saved.length > ${k}`), format);
}
/** 저장한 PNG 에서 줄마다 글씨가 끝나는 곳이 화면의 줄이 끝나는 곳과 같은지 본다. 줄이 다른 낱말에서 나뉘면 끝이 달라진다. 줄의 위쪽 1/5 은 윗줄의 글씨가 내려오므로 뺀다. */
async function pngLines(b, name, shown) {
  await save(b, 'png');
  const lines = shown.flatMap((x) => x.lines.filter((l) => l.bottom > l.top).map((l) => ({ ...l, id: x.id, from: x.from, to: x.to })));
  const { ends, width, height } = await b.run(`inkEnds(0, ${JSON.stringify(lines.map(({ top, bottom, from, to }) => ({ top: top + (bottom - top) * 0.2, bottom, from, to })))})`);
  const off = lines.map((l, i) => ({ ...l, end: ends[i], by: ends[i] - l.right })).filter((l) => l.by > 4 || l.by < (l.math ? -8 : -4)); // 수식의 조각은 글씨 오른쪽에 빈 곳을 지닌다
  const want = await b.inNote("document.querySelector('.note').offsetHeight");
  if (shots) fs.writeFileSync(path.join(shots, `font-${name}.png`), Buffer.from(await b.run('(async () => { let s = ""; const u = saved[0].bytes; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); })()'), 'base64'));
  return { lines: lines.length, off, size: `${width}x${height}`, height: height / 2 - want };
}

/** 문단 30개의 노트를 번갈아 여러 번 열어 가운데 값을 적는다. ready 는 화면 코드가 돌기 시작한 때, 그림은 노트를 그린 뒤 두 프레임이 지난 때다. */
async function times() {
  const b = await open(1);
  await b.go('/host');
  const median = (a) => Math.round([...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]);
  for (const slow of [1, 4]) {
    const kinds = [['이 화면, 너비 800', '/ui/index.html', 0], ['이 화면, 너비 400', '/ui/index.html', 400], ...(other ? [['다른 화면, 너비 800', '/ui/other.html', 0]] : [])].map(([name, src, width]) => ({ name, src, width, ready: [], shown: [] }));
    for (let i = 0; i < 12; i += 1) {
      for (const k of kinds) {
        await b.run('document.querySelector("iframe")?.remove()');
        await b.slow(slow);
        await b.run(`openNote(${JSON.stringify(body(k.width, 1, 31))}, ${k.width === 400 ? 412 : 1200}, 900, ${JSON.stringify(k.src)})`);
        await b.drawn(k.name);
        if (i > 1) { const [r, s] = await b.run('[readyAt, renderedAt]'); k.ready.push(r); k.shown.push(s); }
      }
    }
    for (const k of kinds) console.log(`${slow === 1 ? '이 PC' : `CPU ${slow}배 느리게`}, ${k.name}: ready ${median(k.ready)}ms, 그림 ${median(k.shown)}ms (10번의 가운데 값, ${Math.round(Math.min(...k.shown))}~${Math.round(Math.max(...k.shown))})`);
  }
  await b.close();
}

const seen = {};
const html = {};
try {
  if (TIMES) { await times(); SCALES.length = 0; }
  for (const scale of SCALES) {
    const b = await open(scale);
    await b.go('/host?lang=en');
    await b.run(`openNote(${JSON.stringify(body(400, 0, COUNT))}, 412, 900)`);
    await b.drawn('400 노트');
    const real = await b.run('devicePixelRatio');
    if (Math.abs(real - scale) > 0.001) throw new Error(`기기 배율이 ${scale} 이 아니라 ${real} 이다`);
    const fonts = await b.inNote("(() => { const f = [...document.fonts].filter((x) => x.family.includes('Pretendard')); return [f.filter((x) => x.status === 'loaded').length, f.length]; })()");
    const times = await b.run('[Math.round(readyAt), Math.round(renderedAt)]');
    seen[scale] = await b.inNote(LINES);
    // 화면 코드가 잰 줄(screen/lines.js)도 이 검사가 따로 잰 줄과 같아야 한다
    const own = await b.inNote('__note.lines().reduce((n, l) => n + l.starts.length, 0)');
    const same = own === seen[scale].reduce((n, x) => n + x.breaks, 0);
    if (!same) failed += 1;
    const fixed = await b.inNote('__note.linesFixed()');
    if (await b.inNote('innerWidth === 0')) throw new Error('화면이 배치되지 않았다');
    console.log(`배율 ${scale}: 고친 문단 ${fixed}개, 글꼴 조각 ${fonts.join('/')}개 읽힘, ready ${times[0]}ms, 문단 ${COUNT}개를 그리기까지 ${times[1]}ms, screen/lines.js 의 줄 수가 검사와 ${same ? '같음' : '다름'}`);
    if (scale === SCALES[0]) { await save(b, 'html'); fs.writeFileSync(path.join(tmp, 'note.html'), await b.run('new TextDecoder().decode(saved[0].bytes)')); console.log(`저장한 HTML: ${fs.statSync(path.join(tmp, 'note.html')).size} 바이트`); }
    for (const width of LINES_ONLY ? [] : [400, 800]) {
      let lines = 0; let sizes = []; const off = []; const tall = [];
      for (let from = 0; from < PNG_COUNT; from += PNG_BLOCKS) {
        // 800 노트는 너비를 적지 않은 0.2.0 노트다
        await b.run(`openNote(${JSON.stringify(body(width === 400 ? 400 : 0, from, from + PNG_BLOCKS))}, ${width === 400 ? 412 : 1200}, 900)`);
        await b.drawn(`${width} 노트`);
        await b.until(() => b.inNote("[...document.fonts].every((f) => f.status !== 'loading')"), '글꼴');
        await sleep(50);
        if (!lines && from) throw new Error('PNG 와 견줄 줄이 없다');
        const r = await pngLines(b, `${width}-x${scale}-${from}`, await b.inNote(LINES));
        lines += r.lines; sizes.push(r.size); off.push(...r.off); if (width === 400 ? r.height < -1 : Math.abs(r.height) > 1) tall.push(r.height); // 400 노트의 그림에는 노트 아래에 카드가 더 온다
      }
      if (off.length || tall.length) failed += 1;
      console.log(`${off.length || tall.length ? '다름' : '같음'}  배율 ${scale} 의 화면과 PNG, 너비 ${width}: 줄 ${lines}개 가운데 끝이 다른 줄 ${off.length}개${tall.length ? `, 높이가 다른 그림 ${tall.length}장(${tall.join(', ')}px)` : ''} (${sizes[0]} 등 ${sizes.length}장)`);
      for (const l of off.slice(0, 3)) console.log(`      ${l.id} "${l.text}" 화면 ${l.right.toFixed(1)}px, PNG ${l.end.toFixed(1)}px`);
    }
    // 화면의 언어(html 의 lang)와 저장한 HTML
    await b.go('/host?lang=ko');
    await b.run(`openNote(${JSON.stringify(body(400, 0, COUNT))}, 1200, 900)`);
    await b.drawn('한국어 화면');
    compare(`배율 ${scale} 의 영어 화면(412px 틀)과 한국어 화면(1200px 틀)`, seen[scale], await b.inNote(LINES));
    if (scale === SCALES[0]) {
      await b.run(`openNote(${JSON.stringify(body(400, 0, COUNT))}, 412, 900, '/ui/foreign.html')`);
      await b.drawn('다른 글꼴의 기기');
      compare('수식 안의 한글을 다른 글꼴로 그리는 기기', seen[scale], await b.inNote(LINES));
    }
    await b.go('/saved/note.html');
    await b.run('document.fonts.ready.then(() => 1)');
    html[scale] = await b.run(LINES);
    compare(`배율 ${scale} 의 화면과 배율 ${SCALES[0]} 에서 저장한 HTML`, seen[scale], html[scale]);
    if (b.problems.length) { failed += 1; console.log('화면의 오류:', b.problems.slice(0, 5)); }
    await b.close();
  }
  for (const scale of SCALES.slice(1)) compare(`배율 ${SCALES[0]} 과 배율 ${scale}`, seen[SCALES[0]], seen[scale]);
  if (!TIMES) {
    // 줄 높이의 반올림이 배율마다 달라 수식이 든 문단은 높이가 조금 다르다. 선은 블록마다 따로 놓이므로 쌓이지 않는다
    const by = seen[SCALES[0]].map((x, i) => Math.max(...SCALES.map((s) => Math.abs(seen[s][i].height - x.height))));
    const most = Math.max(...by);
    if (most > HEIGHT_SLACK) failed += 1;
    console.log(`배율 사이의 문단 높이 차이: 가장 큰 것 ${most.toFixed(2)}px, 1px 넘는 문단 ${by.filter((x) => x > 1).length}개`);
  }
} finally {
  server.close();
  if (current && current.exitCode === null) current.kill();
  await sleep(300);
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* 브라우저가 아직 쥐고 있다 */ }
}
if (!TIMES) console.log(failed ? `실패 ${failed}건` : '모두 같다');
process.exit(failed ? 1 : 0);
