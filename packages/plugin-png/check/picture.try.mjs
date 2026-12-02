// 실제 코어와 실제 호스트 화면으로 PNG 그림 화면을 처음부터 끝까지 눌러 본다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-png/check/core.check.mjs
// 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다. 포트는 AIC_PORT, 기본 4535 와 그 다음).
// 논리는 src/logic.ts 를 메모리 안에서 묶어 올린다(dist/ 는 논리의 build.mjs 가 맡으므로 쓰지 않는다).
// AI 의 조작, read_selection, read_image 는 코어의 Engine, Generations, ConceptScreens 를 직접 부른다. 사람의 일은 모두 화면을 누르고
// 끌고 글자를 치고 파일 고르기 창에 파일을 넣어서 한다.
// Edge 나 Chrome 이 필요하다(AIC_BROWSER). 화면 사진을 남기려면 AIC_SHOTS 에 폴더를 적는다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { AI_ID, Auth, Engine, HUMAN_ID, makePlugin, openStorage, PluginRunner, Reads } from '../../core/src/index.ts';
import { startCoreServer } from '../../core/src/host/server.ts';
import { Generations } from '../../core/src/generation/generation.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.AIC_PORT ?? 4541);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-png-core-'));
const downloads = path.join(tmp, 'downloads');
fs.mkdirSync(downloads);
const shots = process.env.AIC_SHOTS ?? null;

const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find((p) => fs.existsSync(p));
if (!browserPath) { console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다'); process.exit(2); }
for (const f of ['manifest.json', 'src/logic.ts']) if (!fs.existsSync(path.join(pluginDir, f))) { console.error(`논리가 아직 없다(${f}). 돌리지 못했다`); process.exit(2); }

// ---- PNG 만들기와 풀기(8비트) ----
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (buf) => { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, body) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  const tb = Buffer.concat([Buffer.from(type, 'latin1'), body]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(tb));
  return Buffer.concat([len, tb, crc]);
}
function encodePng(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y += 1) Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function decodePng(buf) {
  let p = 8;
  let w = 0;
  let h = 0;
  let type = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const t = buf.toString('latin1', p + 4, p + 8);
    const body = buf.subarray(p + 8, p + 8 + len);
    if (t === 'IHDR') { w = body.readUInt32BE(0); h = body.readUInt32BE(4); type = body[9]; if (body[8] !== 8) throw new Error('8비트만 푼다'); }
    if (t === 'IDAT') idat.push(body);
    p += 12 + len;
  }
  const bpp = type === 6 ? 4 : type === 2 ? 3 : type === 4 ? 2 : 1;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const out = new Uint8Array(w * h * 4);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < h; y += 1) {
    const f = raw[y * (stride + 1)];
    const cur = new Uint8Array(stride);
    for (let i = 0; i < stride; i += 1) {
      const x = raw[y * (stride + 1) + 1 + i];
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v = x;
      if (f === 1) v = x + a;
      else if (f === 2) v = x + b;
      else if (f === 3) v = x + ((a + b) >> 1);
      else if (f === 4) { const pp = a + b - c; const pa = Math.abs(pp - a); const pb = Math.abs(pp - b); const pc = Math.abs(pp - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      cur[i] = v & 0xff;
    }
    for (let x = 0; x < w; x += 1) {
      const o = (y * w + x) * 4;
      const s = x * bpp;
      if (type === 6) out.set(cur.subarray(s, s + 4), o);
      else if (type === 2) { out.set(cur.subarray(s, s + 3), o); out[o + 3] = 255; } else if (type === 4) { out[o] = out[o + 1] = out[o + 2] = cur[s]; out[o + 3] = cur[s + 1]; } else { out[o] = out[o + 1] = out[o + 2] = cur[s]; out[o + 3] = 255; }
    }
    prev = cur;
  }
  return { w, h, data: out };
}
const pxAt = (img, x, y) => Array.from(img.data.slice((y * img.w + x) * 4, (y * img.w + x) * 4 + 4));
// 96×64 그림: 왼쪽 반은 빨강, 오른쪽 반은 파랑이고 파랑 안에 노란 네모(64~80, 24~40)가 있다
const RED = [229, 57, 53, 255];
const BLUE = [30, 136, 229, 255];
const YELLOW = [253, 216, 53, 255];
const pic = new Uint8Array(96 * 64 * 4);
for (let y = 0; y < 64; y += 1) for (let x = 0; x < 96; x += 1) pic.set(x >= 64 && x < 80 && y >= 24 && y < 40 ? YELLOW : x < 48 ? RED : BLUE, (y * 96 + x) * 4);
const PICTURE = encodePng(96, 64, pic);
const picturePath = path.join(tmp, 'blocks.png');
fs.writeFileSync(picturePath, PICTURE);

// ---- 코어 ----
const runner = await PluginRunner.create();
const made = await build({ entryPoints: [path.join(pluginDir, 'src/logic.ts')], bundle: true, format: 'iife', target: 'es2022', platform: 'neutral', mainFields: ['module', 'main'], conditions: ['import'], legalComments: 'none', logLevel: 'warning', write: false });
const plugin = makePlugin(JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8')), made.outputFiles[0].text, pluginDir);
const plugins = new Map([[plugin.manifest.id, plugin]]);
const storage = await openStorage('sqlite::memory:');
const auth = new Auth(storage);
await auth.ensureDefaults();
const humanKey = await auth.issue(HUMAN_ID);
const engine = new Engine(storage, runner, plugins);
const reads = new Reads(engine);
const generations = new Generations(engine, reads);
const concepts = new ConceptScreens(engine, reads);
const doc = (await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: 'PNG 그림 확인', plugin: 'aic.png' })).documentId;
const ai = { documentId: doc, participant: AI_ID, tool: { name: 'check' } };
let reqNo = 0;
const latest = () => storage.transaction(doc, async (tx) => (await tx.latestRevision()));
async function aiApply(steps) {
  const r = await engine.apply(ai, { requestId: `ai-${(reqNo += 1)}`, base: await latest(), steps });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}
// 사람이 화면에서 한 조작은 아직 공통 history 에 들지 않았을 수 있다. 다른 참여자의 변경까지 얹은 상태를 읽는다
const screen = async () => { const r = await reads.readConcept(ai, null, null, { forScreen: true }); return r.withOthers ?? r.body; };
const readSelection = async () => (await generations.readAnySelection(ai, null)).text;
const currentSelection = () => storage.transaction(doc, (tx) => tx.currentConceptSelection(HUMAN_ID));
// 데이터 폴더 없이 띄운 코어는 언어를 주지 않으면 화면에 한국어를 알린다. 이 확인은 영어 화면을 본다
const server = await startCoreServer({ engine, auth, plugins, port: PORT, language: 'en' });

// ---- 브라우저 ----
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, 'about:blank'], { stdio: 'ignore' });
let list;
for (let i = 0; i < 150; i += 1) { try { list = await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json(); if (list.find((t) => t.type === 'page')) break; } catch {} await sleep(100); }
const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let seq = 0;
const waits = new Map();
const sessions = new Set();
const problems = [];
const choosers = [];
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
    for (const x of ['Runtime.enable', 'Log.enable', 'Page.enable']) send(x, {}, s).catch(() => {});
    send('Page.setInterceptFileChooserDialog', { enabled: true }, s).catch(() => {});
    send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false }, s).catch(() => {});
  }
  if (m.method === 'Target.detachedFromTarget') sessions.delete(m.params.sessionId);
  if (m.method === 'Page.fileChooserOpened') choosers.push({ ...m.params, sessionId: m.sessionId });
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon/.test(m.params.entry.url ?? '')) problems.push(m.params.entry.text);
};
await send('Runtime.enable');
await send('Page.enable');
await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true });
await send('Log.enable');
await send('Page.setInterceptFileChooserDialog', { enabled: true });
await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });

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
async function inFrame(match, expression) {
  for (const s of [undefined, ...sessions]) {
    let tree;
    try { tree = await send('Page.getFrameTree', {}, s); } catch { continue; }
    const frames = [];
    const walk = (n) => { frames.push(n.frame); for (const c of n.childFrames ?? []) walk(c); };
    walk(tree.frameTree);
    for (const f of frames.filter(match)) {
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
const frame = (expr) => inFrame((f) => /\/plugin\/aic\.png\/ui\//.test(f.url), expr);
const framePos = () => main(`(() => { const b = document.getElementById('view').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
const paperNow = () => frame(`(() => { const p = document.getElementById('paper'); const b = p.getBoundingClientRect(); return { left: b.left, top: b.top, zoom: b.width / document.getElementById('drawing').viewBox.baseVal.width }; })()`);
async function toPage(x, y) {
  const f = await framePos();
  const p = await paperNow();
  return { x: f.x + p.left + x * p.zoom, y: f.y + p.top + y * p.zoom };
}
const mouse = (type, p, modifiers = 0) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, modifiers });
async function clickAt(q, modifiers = 0) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, buttons: 0, modifiers }); await mouse('mousePressed', q, modifiers); await mouse('mouseReleased', q, modifiers); await sleep(150); }
async function dragPage(p, q) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, buttons: 0 });
  await mouse('mousePressed', p);
  await sleep(80);
  for (let i = 1; i <= 8; i += 1) await mouse('mouseMoved', { x: p.x + ((q.x - p.x) * i) / 8, y: p.y + ((q.y - p.y) * i) / 8 });
  await mouse('mouseReleased', q);
  await sleep(150);
}
const clickDrawing = async (x, y, modifiers = 0) => clickAt(await toPage(x, y), modifiers);
async function pluginPoint(selectorExpr, what) {
  const b = await waitFor(() => frame(`(() => { const b = ${selectorExpr}; if (!b || b.disabled || b.hidden) return null; b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); return r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`), what);
  const f = await framePos();
  return { x: f.x + b.x, y: f.y + b.y };
}
// 아이콘 버튼은 글자가 없으므로 이름(aria-label)으로도 찾는다
const clickButton = async (label) => clickAt(await pluginPoint(`[...document.querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(label)} || x.getAttribute('aria-label') === ${JSON.stringify(label)})`, `${label} 버튼`));
const talkText = () => frame(`document.getElementById('talkBar').hidden ? '' : document.getElementById('talkBar').innerText`);
const drawnRev = () => main('drawnRev');
const waitDrawn = async (rev) => waitFor(async () => (await drawnRev()) === rev && (await main(`renderedRevs.has(${JSON.stringify(rev)})`)), `화면이 ${rev} 를 그림`, 15000);
async function chooseFile(file, before) {
  const c = await waitFor(() => choosers.length > before && choosers.at(-1), '파일 고르기 창');
  await send('DOM.setFileInputFiles', { files: [file], backendNodeId: c.backendNodeId }, c.sessionId);
}
/** 화면에 보이는 그림 SVG 를 그 크기의 canvas 에 그려 픽셀을 얻는다(화면이 지금 보이는 그림 전체의 픽셀을 얻는 방법과 같다). */
const screenPixels = async () => {
  const px = await frame(`(async () => {
    const d = document.getElementById('drawing'); const vb = d.viewBox.baseVal;
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + vb.width + '" height="' + vb.height + '" viewBox="0 0 ' + vb.width + ' ' + vb.height + '">' + d.innerHTML + '</svg>';
    const img = new Image();
    await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error('그림을 열지 못함')); img.src = 'data:image/svg+xml;base64,' + btoa(svg); });
    await img.decode();
    const c = document.createElement('canvas'); c.width = vb.width; c.height = vb.height;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0);
    return { w: vb.width, h: vb.height, data: Array.from(x.getImageData(0, 0, vb.width, vb.height).data) };
  })()`);
  return { w: px.w, h: px.h, data: Uint8Array.from(px.data) };
};
const near = (a, b, eps, what) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= eps, `${what}: ${a} 와 ${b} 가 다르다`));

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


// ---- 여기부터는 실제 그림 한 장으로 해 보는 순서다. node --import tsx packages/plugin-png/check/picture.try.mjs <png 파일> ----
// 점검이 아니라 사람이 결과 사진을 보려고 돌린다. 사진은 AIC_SHOTS 폴더에 남는다. 위치는 1254×1254 수달 그림에 맞춘 것이다.
const file = process.argv[2];
if (!file || !fs.existsSync(file)) { console.error('PNG 파일 경로를 준다'); process.exit(2); }
const shot = async (name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, name), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64')); } };
const timed = async (what, fn) => { const t = Date.now(); const v = await fn(); console.log(`  ${what}: ${Date.now() - t}ms`); return v; };
await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });

let envelope = null;
let base = null;
await step('실제 그림으로 시작', async () => {
  await waitFor(() => frame(`!document.getElementById('startView').hidden && !!document.getElementById('drop')`), '시작 화면', 15000);
  const c0 = choosers.length;
  await clickButton('Choose file');
  await timed('파일을 고른 뒤 그림이 보이기까지', async () => { await chooseFile(file, c0); await waitFor(async () => (await screen()).canvas, '그림판이 생김', 30000); await waitDrawn(await latest()); });
  const s = await screen();
  console.log(`  그림판 ${s.canvas.width}×${s.canvas.height}, 그림 파일 ${s.images[0].name} ${s.images[0].bytes} 바이트`);
  base = s.pieces[0].id;
  await shot('try-1-start.png');
});
await step('봉투를 비슷한 색으로 골라 떼어 낸다', async () => {
  await clickButton('Similar colors');
  await timed('비슷한 색 고르기', async () => { await clickDrawing(850, 600); await waitFor(async () => /Similar colors/.test(await talkText()), '봉투를 고름', 20000); });
  console.log(`  뜨는 칸: ${(await talkText()).split('\n')[0]}`);
  await shot('try-2-picked.png');
  await timed('떼어 내기', async () => { await clickButton('Lift'); await waitFor(async () => (await screen()).pieces.length === 2, '떼어 냄', 20000); await waitDrawn(await latest()); });
  envelope = (await screen()).pieces[1].id;
  await shot('try-3-lifted.png');
});
await step('AI 가 봉투 조각에 이름을 붙이고 색조를 돌리고 옮기고 돌린다', async () => {
  await timed('AI 조작 네 개와 화면 다시 그리기', async () => {
    await aiApply([
      { op: 'piece.set', input: { piece: envelope, name: '봉투' } },
      { op: 'piece.adjust', input: { piece: envelope, hue: 150 } },
      { op: 'piece.place', input: { piece: envelope, move: [-40, 60], rotate: -12 } },
    ]);
    await waitDrawn(await latest());
  });
  await shot('try-4-ai-edited.png');
});
await step('꼬리 끝을 골라 말과 함께 보내고 AI 가 읽는다', async () => {
  await clickButton('Similar colors');
  await clickDrawing(215, 870);
  await waitFor(async () => /Similar colors/.test(await talkText()), '꼬리 끝을 고름', 20000);
  await clickAt(await pluginPoint(`document.querySelector('#talkBar input[type=text]')`, '할 말 칸'));
  await send('Input.insertText', { text: '여기를 주황색으로' });
  await timed('AI 에게 보내기', async () => { await clickButton('Send to AI'); await waitFor(async () => { const x = await currentSelection(); return x && x.said === '여기를 주황색으로' ? x : null; }, '코어에 보관된 선택', 20000); });
  await shot('try-5-sent.png');
  console.log('---- AI 가 read_selection 으로 읽는 글 ----');
  console.log(await readSelection());
  const sel = await currentSelection();
  const region = sel.payload.region;
  await aiApply([
    { op: 'piece.lift', as: '$tail', input: { where: region, from: base, cut: false, name: '꼬리 끝' } },
    { op: 'piece.adjust', input: { piece: '$tail', tint: { color: '#f08c2e', amount: 0.85 } } },
  ]);
  await waitDrawn(await latest());
  await shot('try-6-tail.png');
});
await step('AI 가 read_concept 와 read_image 로 읽고, 사람이 PNG 로 저장한다', async () => {
  console.log('---- AI 가 read_concept 로 읽는 글 ----');
  console.log((await reads.readConcept(ai, null, null)).text);
  const out = await timed('read_image 768', () => concepts.readImage(ai, { size: 768 }));
  console.log(`  ${out.text}`);
  if (shots) fs.writeFileSync(path.join(shots, 'try-read-image.png'), out.png.bytes);
  // 한 부분만 크게 보기(view): 구역, 그 조각만, 사람이 고른 영역의 덧칠
  const sel = await currentSelection();
  for (const [name, view] of [['q2', { piece: 'q.2' }], ['q21', { piece: 'q.2.1' }], ['envelope-alone', { piece: envelope, alone: true, margin: 24 }], ['region-marked', { region: sel.payload.region, mark: true, margin: 60 }]]) {
    const part = await timed(`read_image view ${JSON.stringify(view)}`, () => concepts.readImage(ai, { size: 512, view }));
    console.log(`  ${part.text}`);
    if (shots) fs.writeFileSync(path.join(shots, `try-view-${name}.png`), part.png.bytes);
  }
  await clickButton('Save');
  await timed('PNG 로 저장', async () => { await clickButton('Save PNG'); await waitFor(() => fs.readdirSync(downloads).some((f) => f.endsWith('.png') && fs.statSync(path.join(downloads, f)).size > 0), '내려받은 PNG 파일', 30000); await sleep(500); });
  const name = fs.readdirSync(downloads).find((f) => f.endsWith('.png'));
  console.log(`  저장한 파일 ${name}, ${fs.statSync(path.join(downloads, name)).size} 바이트`);
  if (shots) fs.copyFileSync(path.join(downloads, name), path.join(shots, 'try-saved.png'));
  await clickButton('Pieces and info');
  await sleep(400);
  await shot('try-7-side.png');
});

for (const r of results) console.log(r);
if (problems.length) { console.log(`브라우저 오류 ${problems.length}개:\n${problems.join('\n')}`); process.exitCode = 1; }
await Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]);
ws.close();
browser.kill();
await server.close();
await storage.close();
await sleep(300);
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch {}
process.exit(process.exitCode ?? 0);
