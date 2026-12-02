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
const PORT = Number(process.env.AIC_PORT ?? 4535);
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

await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });

/** 이 작업의 파일 목록(코어가 지닌 것). */
const workFileRows = () => storage.transaction(doc, (tx) => tx.workFiles());

await step('파일로 시작: 사람이 [파일 고르기] 를 누르면 호스트의 고르는 창(pickFile)이 열리고, 고른 PNG 가 작업의 파일로 올라가 그 파일 id 로 그림판이 생기며, 화면이 readFile 로 받아 그린다', async () => {
  await waitFor(() => frame(`!document.getElementById('startView').hidden && !!document.getElementById('drop')`), '시작 화면', 15000);
  if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, 'core-start.png'), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64')); }
  const caps = await frame(`document.getElementById('drop').innerText`);
  assert.match(caps, /WebP goes in as PNG/, '작업의 파일이 있는 호스트의 글이다');
  const c0 = choosers.length;
  await clickButton('Choose file');
  await chooseFile(picturePath, c0);
  await waitFor(async () => (await screen()).canvas, '그림판이 생김');
  const s = await screen();
  assert.deepEqual([s.canvas.width, s.canvas.height, s.images.length, s.pieces.length], [96, 64, 1, 1]);
  assert.equal(s.images[0].name, 'blocks.png');
  assert.match(String(s.images[0].file), /^file-\d+$/, `그림 파일은 작업의 파일 id 를 가리킨다: ${JSON.stringify(s.images[0])}`);
  assert.equal(s.images[0].mime, 'image/png');
  const rows = await workFileRows();
  assert.deepEqual(rows.map((r) => [r.id, r.fileName, r.mediaType]), [[s.images[0].file, 'blocks.png', 'image/png']], '코어가 그 파일을 지닌다');
  await waitDrawn(await latest());
  const px = await screenPixels();
  near(pxAt(px, 5, 5), RED, 1, '빨강');
  near(pxAt(px, 70, 30), YELLOW, 1, '노랑');
  near(pxAt(px, 90, 60), BLUE, 1, '파랑');
});

let yellowId = null;
let baseId = null;
await step('비슷한 색으로 노란 네모를 골라 떼어 내면 실제 논리가 고른 모양 PNG 로 새 조각을 만들고 원래 조각의 그곳을 지운다', async () => {
  await clickButton('Similar colors');
  await clickDrawing(72.5, 32.5);
  await waitFor(async () => /Similar colors 16×16, 256 pixels/.test(await talkText()), '노란 네모를 고름');
  await clickButton('Lift');
  await waitFor(async () => (await screen()).pieces.length === 2, '떼어 냄');
  const s = await screen();
  baseId = s.pieces[0].id;
  yellowId = s.pieces[1].id;
  assert.equal(s.pieces[1].clip.length, 1);
  assert.equal(s.pieces[1].clip[0].kind, 'mask');
  assert.deepEqual([s.pieces[1].clip[0].x, s.pieces[1].clip[0].y, s.pieces[1].clip[0].w, s.pieces[1].clip[0].h], [64, 24, 16, 16]);
  assert.equal(s.pieces[0].holes.length, 1, '원래 조각의 그곳을 지웠다');
  assert.equal(s.pieces[1].from, baseId);
  await waitDrawn(await latest());
  await waitFor(async () => (await talkText()).includes(yellowId), '새 조각을 고름');
});

await step('새 조각을 끌어 옮기면 실제 코어에 piece.place 의 move 가 저장되고, 화면이 옮긴 그림을 그린다', async () => {
  await dragPage(await toPage(72, 32), await toPage(32, 32));
  await waitFor(async () => (await screen()).pieces[1].place.move[0] === -40, '옮김 저장');
  const s = await screen();
  assert.deepEqual(s.pieces[1].place.move, [-40, 0]);
  await waitDrawn(await latest());
  const px = await screenPixels();
  near(pxAt(px, 30, 30), YELLOW, 1, '옮긴 노랑');
  assert.equal(pxAt(px, 70, 30)[3], 0, '뗀 곳은 투명하다');
});

let regionId = null;
await step('빨간 곳을 비슷한 색으로 골라 말과 함께 보내면 자동 영역이 남고, AI 가 read_selection 으로 그 영역과 말을 읽는다', async () => {
  await clickButton('Similar colors');
  await clickDrawing(5.5, 5.5);
  await waitFor(async () => /Similar colors 48×64/.test(await talkText()), '빨간 곳을 고름');
  // 고르기만 한 것도 AI 가 읽는다(보내지 않음)
  await waitFor(async () => /(화면에서 지금 고른 것\(보내지 않음\)|Picked on screen now \(not sent\))/.test(await readSelection()), '고르기만 한 것이 읽힘');
  await clickAt(await pluginPoint(`document.querySelector('#talkBar input[type=text]')`, '할 말 칸'));
  await send('Input.insertText', { text: '이 빨간 곳을 조금 어둡게' });
  await clickButton('Send to AI');
  const sel = await waitFor(async () => { const x = await currentSelection(); return x && x.said === '이 빨간 곳을 조금 어둡게' ? x : null; }, '코어에 보관된 선택');
  const s = await screen();
  const auto = s.regions.filter((r) => r.auto);
  assert.equal(auto.length, 1);
  regionId = auto[0].id;
  assert.equal(auto[0].shape.kind, 'mask');
  assert.deepEqual(sel.records, [regionId, baseId]);
  assert.equal(sel.payload.format, 'aic.png/selection-1');
  assert.equal(sel.payload.where, regionId);
  assert.equal(sel.payload.pixels, 48 * 64 - 16 * 16, '옮긴 노랑이 덮은 곳은 빠진다');
  assert.deepEqual(sel.payload.colors[0], { color: '#e53935', share: 1 });
  const text = await readSelection();
  assert.match(text, /이 빨간 곳을 조금 어둡게/);
  assert.ok(text.includes(regionId), `선택 설명에 영역 id 가 있다: ${text}`);
  if (shots) fs.writeFileSync(path.join(shots, 'core-sent.png'), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
});

await step('AI 가 piece.adjust 로 노란 조각의 색조를 돌리면 사람 화면의 그림이 바뀐다', async () => {
  await aiApply([{ op: 'piece.adjust', input: { piece: yellowId, hue: 180 } }]);
  await waitDrawn(await latest());
  assert.match(await frame(`document.getElementById('pieceDefs').innerHTML`), /hueRotate" values="180"/);
  const px = await screenPixels();
  const c = pxAt(px, 30, 30);
  assert.ok(c[2] > c[0] && c[3] === 255, `노랑이 색조 180도로 파랑 쪽이 되었다: ${c}`);
  near(pxAt(px, 5, 5), RED, 1, '빨강은 그대로');
});

let saved = null;
await step('PNG 로 저장하면 실제 코어가 화면과 같은 그림의 PNG 를 내려 주고, 그 픽셀이 화면의 픽셀과 같다', async () => {
  const caps = await main('METHODS.capabilities()');
  assert.ok(caps.output.includes('png'), JSON.stringify(caps));
  await clickButton('Save');
  await clickButton('Save PNG');
  await waitFor(() => fs.readdirSync(downloads).some((f) => f.endsWith('.png') && fs.statSync(path.join(downloads, f)).size > 0), '내려받은 PNG 파일', 20000);
  await sleep(300);
  const name = fs.readdirSync(downloads).find((f) => f.endsWith('.png'));
  assert.match(name, /^blocks-96x64\.png$/, `파일 이름은 첫 그림 파일의 이름과 픽셀 크기다: ${name}`);
  saved = decodePng(fs.readFileSync(path.join(downloads, name)));
  assert.deepEqual([saved.w, saved.h], [96, 64]);
  near(pxAt(saved, 5, 5), RED, 1, '저장한 빨강');
  near(pxAt(saved, 90, 60), BLUE, 1, '저장한 파랑');
  assert.equal(pxAt(saved, 70, 30)[3], 0, '뗀 곳은 투명하다');
  const px = await screenPixels();
  let off = 0;
  for (let i = 0; i < 96 * 64; i += 1) for (let k = 0; k < 4; k += 1) if (Math.abs(px.data[i * 4 + k] - saved.data[i * 4 + k]) > 3) { off += 1; break; }
  console.log(`  화면과 저장한 PNG: 3 넘게 다른 픽셀 ${off}개 / ${96 * 64}`);
  assert.ok(off <= 96 * 64 * 0.01, `화면과 저장한 PNG 가 같다(다른 픽셀 ${off}개)`);
});

await step('AI 가 read_image 로 받는 그림의 픽셀이 사람이 저장한 PNG 와 같다', async () => {
  assert.ok(saved, '앞 단계에서 저장한 그림이 있어야 한다');
  const out = await concepts.readImage(ai, { size: 96 });
  assert.match(out.text, /PNG 96×64 (pixels|픽셀)/);
  const img = decodePng(out.png.bytes);
  assert.deepEqual([img.w, img.h], [96, 64]);
  let off = 0;
  for (let i = 0; i < img.data.length; i += 1) if (img.data[i] !== saved.data[i]) off += 1;
  assert.equal(off, 0, 'read_image 와 저장한 PNG 가 픽셀까지 같다');
});

// ---- 가짜 호스트로만 보던 것을 실제 논리와 실제 호스트 화면에서 본다 ----
/** 코어가 메모리에 둔 이 화면의 고르기만 한 것(setPick). */
const pickNow = () => engine.picks.list(doc).find((p) => p.kind === 'concept') ?? null;
const shot = (name) => { if (!shots) return Promise.resolve(); fs.mkdirSync(shots, { recursive: true }); return send('Page.captureScreenshot', { format: 'png' }).then((s) => fs.writeFileSync(path.join(shots, name), Buffer.from(s.data, 'base64'))); };
/** 화면 위치들을 차례로 지나며 끈다. mid 를 주면 그 번째 위치까지 간 뒤(놓기 전) 부른다. */
async function dragThrough(points, mid = null) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, buttons: 0 });
  await mouse('mousePressed', points[0]);
  await sleep(80);
  for (const [i, p] of points.entries()) {
    if (i === 0) continue;
    await mouse('mouseMoved', p);
    if (mid && mid.at === i) { await sleep(100); await mid.fn(); }
  }
  await mouse('mouseReleased', points.at(-1));
  await sleep(200);
}
/** 오른쪽 칸 조절 막대의 손잡이 가운데(창의 위치). 손잡이를 누르면 값이 뛰지 않고 그 자리에서 끌린다. */
async function thumbOf(aria) {
  const b = await waitFor(() => frame(`(() => { const e = document.querySelector('[aria-label=${JSON.stringify(aria)}]'); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); const min = Number(e.min); const max = Number(e.max); const v = Number(e.value); return r.width > 0 ? { x: r.left + 8 + ((v - min) / (max - min)) * (r.width - 16), y: r.top + r.height / 2, value: v } : null; })()`), `${aria} 막대`);
  const f = await framePos();
  return { x: f.x + b.x, y: f.y + b.y, value: b.value };
}
const labelOfPiece = (p) => p.name || p.id;
const pieceOf = async (id) => (await screen()).pieces.find((p) => p.id === id);
const differs = (a, b, eps) => a.some((v, i) => Math.abs(v - b[i]) > eps);

await step('타원과 둘러 그리기를 실제 브라우저에서 끌어 고르면 where 가 ellipse 와 polygon 으로 코어에 알려진다', async () => {
  await clickButton('Ellipse');
  await dragPage(await toPage(50, 5), await toPage(70, 20));
  const e = await waitFor(() => { const p = pickNow(); return p?.payload?.how === 'ellipse' ? p : null; }, '타원으로 고른 것');
  assert.deepEqual(e.payload.where, { ellipse: [60, 12.5, 10, 7.5] });
  assert.equal(e.payload.unsaved, false);
  await clickButton('Freehand');
  const corners = [[52, 30], [90, 32], [70, 60], [52.5, 30.5]];
  const pts = [];
  for (let i = 0; i < corners.length - 1; i += 1) for (let k = 0; k < 10; k += 1) pts.push(await toPage(corners[i][0] + ((corners[i + 1][0] - corners[i][0]) * k) / 10, corners[i][1] + ((corners[i + 1][1] - corners[i][1]) * k) / 10));
  pts.push(await toPage(52.5, 30.5));
  await dragThrough(pts);
  const l = await waitFor(() => { const p = pickNow(); return p?.payload?.how === 'lasso' ? p : null; }, '둘러 그려 고른 것');
  const poly = l.payload.where.polygon;
  assert.ok(Array.isArray(poly) && poly.length >= 3 && poly.length <= 400, `꼭짓점 ${poly?.length}개`);
  const xs = poly.map((q) => q[0]);
  const ys = poly.map((q) => q[1]);
  for (const [got, want, what] of [[Math.min(...xs), 52, '왼쪽'], [Math.max(...xs), 90, '오른쪽'], [Math.min(...ys), 30, '위'], [Math.max(...ys), 60, '아래']]) assert.ok(Math.abs(got - want) <= 1, `둘러 그린 다각형의 ${what} ${got} 와 ${want}`);
  assert.match(await readSelection(), /(화면에서 지금 고른 것\(보내지 않음\)|Picked on screen now \(not sent\))/);
});

let colorId = null;
await step('[색 바꾸기]: 곳을 고르고 누르면 복사로 뗀 조각이 생기고, 조절 막대를 끌어 놓으면 piece.adjust 가 저장되어 그 곳의 픽셀만 바뀐다. 끌다가 처음 값으로 돌려놓으면 보내지 않고 끄는 중으로 남지 않는다', async () => {
  // 고른 곳의 원래 색이 보이는지 사진으로 본다(빨강, 색을 돌린 조각, 바탕에 걸치게)
  await clickButton('Rectangle');
  await dragPage(await toPage(14, 14), await toPage(46, 46));
  await waitFor(async () => /Rectangle 32×32/.test(await talkText()), '색이 보이는지 볼 곳을 고름');
  await shot('core-pick-color.png');
  await dragPage(await toPage(4, 4), await toPage(20, 20));
  await waitFor(async () => /Rectangle 16×16/.test(await talkText()), '빨간 곳을 고름');
  const before = await screen();
  const holes0 = before.pieces.find((p) => p.id === baseId).holes.length;
  await clickButton('Adjust colors');
  await waitFor(async () => (await screen()).pieces.length === before.pieces.length + 1, '복사로 뗀 조각');
  const s = await screen();
  const made = s.pieces.find((p) => !before.pieces.some((q) => q.id === p.id));
  colorId = made.id;
  assert.equal(made.from, baseId);
  assert.deepEqual(made.clip.map((c) => [c.kind, c.x, c.y, c.w, c.h]), [['rect', 4, 4, 16, 16]]);
  assert.equal(s.pieces.find((p) => p.id === baseId).holes.length, holes0, '복사로 떼어 원래 조각은 그대로다');
  assert.deepEqual(s.pieces.map((p) => p.id), [baseId, colorId, yellowId], '새 조각은 원래 조각 바로 위에 놓인다');
  await waitDrawn(await latest());
  await waitFor(() => frame(`!document.getElementById('side').hidden && !!document.querySelector('[aria-label="Hue"]')`), '오른쪽 칸의 색 조절이 열림');
  await waitFor(async () => (await talkText()).includes(colorId), '새 조각을 고름');
  // 색조 막대를 끌어 놓는다
  const t = await thumbOf('Hue');
  await dragThrough([{ x: t.x, y: t.y }, { x: t.x + 20, y: t.y }, { x: t.x + 40, y: t.y }, { x: t.x + 60, y: t.y }]);
  const hue = await waitFor(async () => { const h = (await pieceOf(colorId)).adjust.hue; return h !== 0 ? h : null; }, 'piece.adjust 저장');
  assert.ok(Math.abs(hue) >= 30, `색조 ${hue}도`);
  await waitDrawn(await latest());
  let px = await screenPixels();
  assert.ok(differs(pxAt(px, 10, 10), RED, 40), `고른 곳의 빨강이 바뀌었다: ${pxAt(px, 10, 10)}`);
  near(pxAt(px, 30, 10), RED, 1, '고른 곳 밖은 그대로');
  near(pxAt(px, 2, 2), RED, 1, '고른 곳 밖은 그대로');
  // 채도 막대를 끌다가 처음 위치로 돌려놓고 놓는다. 값이 그대로라 change 가 오지 않아도 마무리하고 보내지 않는다
  const rev1 = await latest();
  const u = await thumbOf('Saturation');
  let previewed = '';
  await dragThrough([{ x: u.x, y: u.y }, { x: u.x + 20, y: u.y }, { x: u.x + 40, y: u.y }, { x: u.x + 20, y: u.y }, { x: u.x, y: u.y }], { at: 2, fn: async () => { previewed = await frame(`document.getElementById('pieceDefs').innerHTML`); } });
  assert.match(previewed, /type="saturate"/, '끄는 동안은 채도를 화면에서만 미리 보인다');
  assert.equal(await latest(), rev1, '끄는 동안은 보내지 않는다');
  await sleep(800);
  assert.equal(await latest(), rev1, '처음 값으로 돌려놓으면 조작을 보내지 않는다');
  assert.equal((await pieceOf(colorId)).adjust.saturate, 1);
  assert.doesNotMatch(await frame(`document.getElementById('pieceDefs').innerHTML`), /type="saturate"/, '미리 보인 채도를 거두었다');
  // 끄는 중으로 남아 있으면 바뀜을 다시 그리지 않는다. AI 의 바뀜을 다시 그리는지 본다
  await aiApply([{ op: 'piece.set', input: { piece: colorId, name: '색 바꾼 곳' } }]);
  await waitDrawn(await latest());
  await waitFor(async () => /색 바꾼 곳/.test(await talkText()), 'AI 가 붙인 이름이 보임');
  px = await screenPixels();
  assert.ok(differs(pxAt(px, 10, 10), RED, 40), '색 바꾼 조각은 그대로 그려진다');
  await shot('core-recolor.png');
});

await step('조각 목록: 숨기기와 보이기, 위로와 아래로, [지운 곳 되살리기], 지우기가 실제 코어에 저장되고 화면이 그것을 그린다', async () => {
  const name = async (id) => labelOfPiece(await pieceOf(id));
  await clickButton(`Hide ${await name(colorId)}`);
  await waitFor(async () => (await pieceOf(colorId)).hidden === true, '숨김 저장');
  await waitDrawn(await latest());
  near(pxAt(await screenPixels(), 10, 10), RED, 1, '숨기면 그 아래의 빨강이 보인다');
  await clickButton(`Show ${await name(colorId)}`);
  await waitFor(async () => (await pieceOf(colorId)).hidden === false, '보이기 저장');
  await waitDrawn(await latest());
  assert.ok(differs(pxAt(await screenPixels(), 10, 10), RED, 40), '다시 보인다');
  await clickButton(`Move ${await name(colorId)} up`);
  await waitFor(async () => (await screen()).pieces.map((p) => p.id).join() === [baseId, yellowId, colorId].join(), '위로 저장');
  await waitDrawn(await latest());
  await clickButton(`Move ${await name(colorId)} down`);
  await waitFor(async () => (await screen()).pieces.map((p) => p.id).join() === [baseId, colorId, yellowId].join(), '아래로 저장');
  await waitDrawn(await latest());
  // 바탕을 목록에서 골라 지운 곳(노란 네모를 오려 낸 곳)을 되살린다
  await clickAt(await pluginPoint(`document.querySelector('#side [data-pick="${baseId}"]')`, '목록의 바탕'));
  await waitFor(async () => (await talkText()).includes(baseId), '바탕을 고름');
  assert.equal(pxAt(await screenPixels(), 70, 30)[3], 0, '되살리기 전에는 투명하다');
  await clickButton('Restore erased');
  await waitFor(async () => (await pieceOf(baseId)).holes.length === 0, '되살리기 저장');
  await waitDrawn(await latest());
  near(pxAt(await screenPixels(), 70, 30), YELLOW, 1, '바탕의 노랑이 다시 보인다');
  await clickButton(`Delete ${await name(colorId)}`);
  await waitFor(async () => !(await pieceOf(colorId)), '조각 지움 저장');
  await waitDrawn(await latest());
  near(pxAt(await screenPixels(), 10, 10), RED, 1, '지운 조각 아래의 빨강이 보인다');
  assert.equal((await screen()).images.length, 1, '바탕과 같은 그림 파일을 쓰므로 그림 파일은 남는다');
});

await step('[그림 올리기]: 파일 고르기 창으로 고른 PNG 가 piece.add 로 그림판 가운데 맨 위에 올라가고, 응답의 ids 로 새 조각이 골라진다', async () => {
  const green = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < 16 * 16; i += 1) green.set([0, 200, 80, 255], i * 4);
  const file = path.join(tmp, 'sticker.png');
  fs.writeFileSync(file, encodePng(16, 16, green));
  const n0 = (await screen()).pieces.length;
  const c0 = choosers.length;
  await clickButton('Add picture');
  await chooseFile(file, c0);
  await waitFor(async () => (await screen()).pieces.length === n0 + 1, '조각 올림 저장');
  const s = await screen();
  const top = s.pieces.at(-1);
  assert.equal(top.name, 'sticker');
  assert.equal(s.images.at(-1).name, 'sticker.png');
  assert.match(String(s.images.at(-1).file), /^file-\d+$/);
  await waitDrawn(await latest());
  await waitFor(async () => (await talkText()).includes(top.id), '올린 조각을 고름');
  near(pxAt(await screenPixels(), 48, 32), [0, 200, 80, 255], 1, '그림판 가운데에 놓였다');
});

await step('끌어다 놓기: 파일을 그림 칸에 끌어다 놓으면(Input.dispatchDragEvent) 조각으로 올라간다', async () => {
  const pink = new Uint8Array(8 * 8 * 4);
  for (let i = 0; i < 8 * 8; i += 1) pink.set([230, 0, 160, 255], i * 4);
  const file = path.join(tmp, 'dropped.png');
  fs.writeFileSync(file, encodePng(8, 8, pink));
  const n0 = (await screen()).pieces.length;
  const at = await toPage(80, 50);
  for (const type of ['dragEnter', 'dragOver', 'drop']) await send('Input.dispatchDragEvent', { type, x: at.x, y: at.y, data: { items: [], files: [file], dragOperationsMask: 1 } });
  await waitFor(async () => (await screen()).pieces.length === n0 + 1, '놓은 파일이 조각으로 올라감');
  const im = (await screen()).images.at(-1);
  assert.equal(im.name, 'dropped.png');
  assert.match(String(im.file), /^file-\d+$/, '호스트의 addFile 로 작업의 파일이 되었다');
  await waitDrawn(await latest());
});

await step('[자르기]: 사각형으로 고르고 자르면 그림판 크기와 조각의 위치가 바뀌고, 화면의 픽셀은 잘린 것 말고 그대로다', async () => {
  const px0 = await screenPixels();
  await clickButton('Rectangle');
  await dragPage(await toPage(8, 4), await toPage(88, 60));
  await waitFor(async () => /Rectangle 80×56/.test(await talkText()), '자를 곳을 고름');
  const moves0 = Object.fromEntries((await screen()).pieces.map((p) => [p.id, p.place.move]));
  await clickButton('Crop');
  await waitFor(async () => (await screen()).canvas.width === 80, '자르기 저장');
  const s = await screen();
  assert.deepEqual([s.canvas.width, s.canvas.height], [80, 56]);
  for (const p of s.pieces) assert.deepEqual(p.place.move, [moves0[p.id][0] - 8, moves0[p.id][1] - 4], `${p.id} 의 옮김이 자른 만큼 바뀐다`);
  await waitDrawn(await latest());
  assert.equal(await frame(`document.querySelector('#bar [aria-label="Canvas size"]').textContent`), '80×56');
  assert.equal(await talkText(), '', '그림판이 바뀌면 고른 것을 푼다');
  const px1 = await screenPixels();
  assert.deepEqual([px1.w, px1.h], [80, 56]);
  let off = 0;
  for (let y = 0; y < 56; y += 1) for (let x = 0; x < 80; x += 1) if (differs(pxAt(px1, x, y), pxAt(px0, x + 8, y + 4), 3)) off += 1;
  console.log(`  자르기 전과 뒤의 같은 곳: 3 넘게 다른 픽셀 ${off}개 / ${80 * 56}`);
  assert.equal(off, 0, '잘린 것 말고는 그대로다');
});

/** 브라우저가 만든 그림 파일의 바이트(w×h, 왼쪽 반 초록, 오른쪽 반 보라). JPEG 와 WebP 는 Node 로 만들기 어려워 브라우저의 canvas 로 만든다. */
async function browserPicture(type, quality, w = 24, h = 16) {
  const url = await main(`(() => { const c = document.createElement('canvas'); c.width = ${w}; c.height = ${h}; const x = c.getContext('2d'); x.fillStyle = 'rgb(0,170,80)'; x.fillRect(0, 0, ${w / 2}, ${h}); x.fillStyle = 'rgb(140,60,200)'; x.fillRect(${w / 2}, 0, ${w / 2}, ${h}); return c.toDataURL(${JSON.stringify(type)}, ${quality}); })()`);
  assert.ok(url.startsWith(`data:${type};base64,`), `브라우저가 ${type} 를 만들지 못했다`);
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
}
const GREEN = [0, 170, 80, 255];
const PURPLE = [140, 60, 200, 255];

let jpegPiece = null;
await step('JPEG: [그림 올리기] 로 고른 JPEG 은 바꾸지 않고 작업의 파일 그대로 조각이 되고, PNG 저장과 read_image 에서 코어가 그 파일을 그려 화면과 같다', async () => {
  const file = path.join(tmp, 'photo.jpg');
  fs.writeFileSync(file, await browserPicture('image/jpeg', 0.95));
  const n0 = (await screen()).pieces.length;
  const c0 = choosers.length;
  await clickButton('Add picture');
  await chooseFile(file, c0);
  await waitFor(async () => (await screen()).pieces.length === n0 + 1, 'JPEG 조각');
  const s = await screen();
  const im = s.images.at(-1);
  jpegPiece = s.pieces.at(-1).id;
  assert.deepEqual([im.name, im.mime, im.width, im.height], ['photo.jpg', 'image/jpeg', 24, 16]);
  assert.match(String(im.file), /^file-\d+$/);
  const row = (await workFileRows()).find((r) => r.id === im.file);
  assert.equal(row.mediaType, 'image/jpeg', '코어에 JPEG 그대로 있다');
  await waitDrawn(await latest());
  assert.match(await frame(`document.querySelector('#imageDefs image[id="i-${im.id}"]').getAttribute('href').slice(0, 30)`), /^data:image\/jpeg;base64,/, '화면은 readFile 의 JPEG 로 그린다');
  // 그림판 가운데(40, 28)에 놓였다. 화면, 저장한 PNG, read_image 가 같은 픽셀이다
  const px = await screenPixels();
  near(pxAt(px, 31, 28), GREEN, 12, '화면의 JPEG 초록');
  near(pxAt(px, 48, 28), PURPLE, 12, '화면의 JPEG 보라');
  for (const f of fs.readdirSync(downloads)) fs.rmSync(path.join(downloads, f));
  await clickButton('Save');
  await clickButton('Save PNG');
  await waitFor(() => fs.readdirSync(downloads).some((f) => f.endsWith('.png') && fs.statSync(path.join(downloads, f)).size > 0), '내려받은 PNG 파일', 20000);
  await sleep(300);
  const savedNow = decodePng(fs.readFileSync(path.join(downloads, fs.readdirSync(downloads).find((f) => f.endsWith('.png')))));
  near(pxAt(savedNow, 31, 28), GREEN, 12, '저장한 PNG 의 JPEG 초록');
  near(pxAt(savedNow, 48, 28), PURPLE, 12, '저장한 PNG 의 JPEG 보라');
  let off = 0;
  for (let i = 0; i < px.w * px.h; i += 1) for (let k = 0; k < 4; k += 1) if (Math.abs(px.data[i * 4 + k] - savedNow.data[i * 4 + k]) > 8) { off += 1; break; }
  console.log(`  JPEG 이 든 그림, 화면과 저장한 PNG: 8 넘게 다른 픽셀 ${off}개 / ${px.w * px.h}`);
  assert.ok(off <= px.w * px.h * 0.01, `화면과 저장한 PNG 가 같다(다른 픽셀 ${off}개)`);
  // read_image 는 AI 의 상태를 그린다. 사람이 앞에서 한 변경(자르기, JPEG 올리기)을 조작 없는 요청으로 먼저 합친다
  await aiApply([]);
  const out = await concepts.readImage(ai, { size: 80 });
  assert.match(out.text, /PNG 80×56 (pixels|픽셀)/, out.text);
  const img = decodePng(out.png.bytes);
  near(pxAt(img, 31, 28), GREEN, 12, 'read_image 의 JPEG 초록');
  near(pxAt(img, 48, 28), PURPLE, 12, 'read_image 의 JPEG 보라');
  // AI 가 읽는 글에 형식과 작업의 파일 id 가 있다
  assert.match((await reads.readConcept(ai, null)).text, new RegExp(`\\(${im.id}\\) "photo\\.jpg" JPEG 24×16, \\d+ bytes, work file ${im.file}`));
});

await step('WebP: 그림 칸에 놓은 WebP 는 화면이 PNG 로 바꿔 addFile 로 올리고 그 파일 id 로 조각이 되며, 바꿨다고 알린다', async () => {
  const file = path.join(tmp, 'leaf.webp');
  fs.writeFileSync(file, await browserPicture('image/webp', 1, 16, 8));
  const n0 = (await screen()).pieces.length;
  const files0 = (await workFileRows()).length;
  const at = await toPage(10, 10);
  for (const type of ['dragEnter', 'dragOver', 'drop']) await send('Input.dispatchDragEvent', { type, x: at.x, y: at.y, data: { items: [], files: [file], dragOperationsMask: 1 } });
  await waitFor(async () => (await screen()).pieces.length === n0 + 1, '놓은 WebP 의 조각');
  const im = (await screen()).images.at(-1);
  assert.deepEqual([im.name, im.mime, im.width, im.height], ['leaf.png', 'image/png', 16, 8]);
  const rows = await workFileRows();
  assert.equal(rows.length, files0 + 1, 'WebP 원본은 올리지 않고 바꾼 PNG 하나만 올린다');
  assert.equal(rows.find((r) => r.id === im.file).mediaType, 'image/png');
  assert.match(await waitFor(async () => { const t = await frame(`document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent`); return /Converted/.test(t) ? t : null; }, '바꿨다는 알림'), /^Converted leaf\.png to PNG and added it$/);
  await waitDrawn(await latest());
  const px = await screenPixels();
  const top = (await screen()).pieces.at(-1);
  const [x, y] = [Math.round(top.place.move[0]) + 3, Math.round(top.place.move[1]) + 4];
  near(pxAt(px, x, y), GREEN, 4, '바꾼 PNG 의 초록');
});

await step('조각 지우기: 조각을 누르고 Delete 를 누르면 실제 코어에서 그 조각이 지워지고, 위쪽 줄의 지우기 버튼은 조각을 골랐을 때만 보인다', async () => {
  assert.ok(jpegPiece, '앞 단계의 JPEG 조각이 있어야 한다');
  await clickButton('Select piece');
  await clickDrawing(48.5, 28.5);
  await waitFor(async () => (await talkText()).includes(jpegPiece), 'JPEG 조각을 고름');
  assert.equal(await frame(`document.querySelector('[aria-label="Delete selected pieces (Delete)"]').hidden`), false);
  for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
  await waitFor(async () => !(await pieceOf(jpegPiece)), '코어에서 지워짐');
  await waitDrawn(await latest());
  assert.equal(await frame(`document.querySelector('[aria-label="Delete selected pieces (Delete)"]').hidden`), true);
  assert.match(await frame(`document.getElementById('toast').textContent`), new RegExp(`^Deleted .*${jpegPiece}`));
});

await step('[처음부터 다시]: 첫 누름은 묻기만 하고, [네, 처음부터 다시] 를 누르면 실제 코어에서 그림판과 모든 조각이 지워져 시작 화면이 다시 보인다', async () => {
  const rev0 = await latest();
  await clickButton('Start over');
  await waitFor(() => frame(`!document.querySelector('[aria-label="Start over menu"]').hidden`), '묻는 칸');
  await sleep(400);
  assert.equal(await latest(), rev0, '첫 누름은 보내지 않는다');
  await clickButton('Yes, start over');
  await waitFor(async () => (await screen()).canvas === null, '코어에서 그림판이 지워짐');
  const s = await screen();
  assert.deepEqual([s.images.length, s.pieces.length, s.regions.length], [0, 0, 0]);
  await waitFor(() => frame(`!document.getElementById('startView').hidden && !!document.getElementById('drop')`), '시작 화면');
  await shot('core-start-over.png');
});

await step('큰 그림: 10MB 가 넘는 4096 PNG 로 시작하면 화면은 줄인 그림으로 그리고 그렇다고 알리며, PNG 로 저장하면 코어가 원본을 그려 4096 그대로 원본과 같은 픽셀이다', async () => {
  // 무늬 없는 점들이라 압축되지 않아 10MB 를 넘고, 줄인 그림을 늘려 그리면 픽셀이 크게 달라진다
  const [W, H] = [4096, 1024];
  const big = new Uint8Array(W * H * 4);
  const noise = crypto.getRandomValues(new Uint8Array(65536));
  for (let i = 0, n = 0; i < W * H; i += 1) { big[i * 4] = noise[n++ % 65536] ^ (i >>> 16); big[i * 4 + 1] = noise[n++ % 65536] ^ (i >>> 8); big[i * 4 + 2] = noise[(n++ * 7) % 65536] ^ i; big[i * 4 + 3] = 255; }
  const bytes = encodePng(W, H, big);
  const file = path.join(tmp, 'big.png');
  fs.writeFileSync(file, bytes);
  assert.ok(bytes.length > 10 * 1024 * 1024, `10MB 를 넘는 그림이어야 한다(${bytes.length} 바이트)`);
  await waitFor(() => frame(`!document.getElementById('startView').hidden && !!document.getElementById('drop')`), '시작 화면');
  const c0 = choosers.length;
  await clickButton('Choose file');
  await chooseFile(file, c0);
  // 큰 파일이면 호스트가 올리기 전에 사람에게 한 번 묻는다. 사람이 [Upload] 를 누른다
  const ok = await waitFor(() => main(`(() => { const d = document.getElementById('dialogOk'); if (document.getElementById('dialog').hidden || d.textContent !== 'Upload') return null; const r = d.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`), '큰 파일을 올릴지 묻는 창');
  await clickAt(ok);
  try {
    await waitFor(async () => (await screen()).canvas, '큰 그림의 그림판', 60000);
  } catch (e) {
    const toast = await frame(`document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent`).catch(() => '?');
    throw new Error(`${e.message}. 알림: ${toast}. 작업의 파일: ${JSON.stringify((await workFileRows()).map((r) => [r.id, r.fileName, r.bytes, r.large]))}. 브라우저 오류: ${problems.join(' | ')}`);
  }
  const s = await screen();
  assert.deepEqual([s.canvas.width, s.canvas.height], [W, H]);
  const row = (await workFileRows()).find((r) => r.id === s.images[0].file);
  assert.equal(row.large, true, '코어가 큰 파일로 받았다');
  await waitDrawn(await latest());
  await waitFor(() => frame(`[...document.querySelectorAll('.cap')].some((e) => e.textContent === 'Reduced picture' && e.offsetParent !== null)`), '줄인 그림이라는 알림');
  for (const f of fs.readdirSync(downloads)) fs.rmSync(path.join(downloads, f));
  const t0 = Date.now();
  await clickButton('Save');
  await clickButton('Save PNG');
  await waitFor(() => fs.readdirSync(downloads).some((f) => f.endsWith('.png') && fs.statSync(path.join(downloads, f)).size > 0), '내려받은 큰 PNG 파일', 120000);
  await sleep(1500);
  const name = fs.readdirSync(downloads).find((f) => f.endsWith('.png'));
  assert.equal(name, 'big-4096x1024.png');
  const out = fs.readFileSync(path.join(downloads, name));
  const img = decodePng(out);
  assert.deepEqual([img.w, img.h], [W, H]);
  let off = 0;
  for (let i = 0; i < W * H; i += 1) for (let k = 0; k < 4; k += 1) if (Math.abs(img.data[i * 4 + k] - big[i * 4 + k]) > 1) { off += 1; break; }
  console.log(`  큰 그림: 원본 ${bytes.length} 바이트, 저장한 PNG ${out.length} 바이트, ${Date.now() - t0}ms, 1 넘게 다른 픽셀 ${off}개 / ${W * H}`);
  assert.equal(off, 0, `저장한 PNG 가 원본과 같다(다른 픽셀 ${off}개)`);
});

if (shots) {
  fs.mkdirSync(shots, { recursive: true });
  try { if (await frame(`document.getElementById('side').hidden`)) await clickButton('Pieces and info'); await sleep(400); } catch { /* 앞 단계가 실패했으면 그대로 찍는다 */ }
  fs.writeFileSync(path.join(shots, 'core-host.png'), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
}

for (const r of results) console.log(r);
if (problems.length) { console.log(`브라우저 오류 ${problems.length}개:\n${problems.join('\n')}`); process.exitCode = 1; }
// Windows 에서 kill 만으로는 브라우저가 남아 다음 실행이 같은 포트의 옛 브라우저에 붙는다. 먼저 브라우저에게 끄라고 한다
await Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]);
ws.close();
browser.kill();
await server.close();
await storage.close();
await sleep(300);
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch {}
process.exit(process.exitCode ?? 0);
