// 실제 코어와 실제 호스트 화면으로 동영상 화면을 눌러 본다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-video/check/core.check.mjs
// 코어는 이 프로세스 안에서 임시 data 폴더의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다. 포트는 AIC_PORT, 기본 4561 과 그 다음).
// 작업 폴더를 쓰므로(engine.workFolders) 화면의 addFile 이 aic-files/ 에 쓰고 readFile({ original: true }) 가 Blob 을 준다.
// 시험 영상은 ffmpeg 로 만든다(4초, 320x240, 30 fps, testsrc 와 440 Hz 사인파, H.264 + AAC). ffmpeg 가 없으면 2 로 끝난다.
// 논리는 src/logic.ts 를 메모리 안에서 묶어 올린다. AI 의 조작과 read_selection, read_content 는 코어의 Engine, Generations,
// ConceptScreens 를 직접 부른다. 사람의 일은 화면에 끌어다 놓기, 누르기, 끌기, 글자 치기로 한다.
// Edge 나 Chrome 이 필요하다(AIC_BROWSER). 화면 사진을 남기려면 AIC_SHOTS 에 폴더를 적는다.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { AI_ID, Auth, Engine, HUMAN_ID, makePlugin, openStorage, PluginRunner, Reads } from '../../core/src/index.ts';
import { startCoreServer } from '../../core/src/host/server.ts';
import { Generations } from '../../core/src/generation/generation.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { WorkFolders } from '../../core/src/files/folder.ts';
import { stopPngRenderer } from '../../core/src/render/png.ts';

process.env.AIC_NO_BROWSER = '1';
const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.AIC_PORT ?? 4561);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-video-core-'));
const shots = process.env.AIC_SHOTS ?? null;

const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find((p) => fs.existsSync(p));
if (!browserPath) { console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다'); process.exit(2); }
const ff = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
if (ff.status !== 0) { console.error('ffmpeg 를 찾지 못했다. 시험 영상을 만들 수 없어 돌리지 못했다'); process.exit(2); }

// ---- 시험 영상 ----
const mp4 = path.join(tmp, 'test.mp4');
const made = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', mp4], { encoding: 'utf8' });
if (made.status !== 0) { console.error(`ffmpeg 가 시험 영상을 만들지 못했다: ${made.stderr}`); process.exit(2); }
const mp4Bytes = fs.readFileSync(mp4);
console.log(`시험 영상: ${mp4Bytes.length} 바이트`);

// ---- 코어 ----
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(dataDir);
const runner = await PluginRunner.create();
const bundle = await build({ entryPoints: [path.join(pluginDir, 'src/logic.ts')], bundle: true, format: 'iife', target: 'es2022', platform: 'neutral', mainFields: ['module', 'main'], conditions: ['import'], legalComments: 'none', logLevel: 'warning', write: false });
const plugin = makePlugin(JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8')), bundle.outputFiles[0].text, pluginDir);
const plugins = new Map([[plugin.manifest.id, plugin]]);
const storage = await openStorage(`sqlite:${path.join(dataDir, 'aic.sqlite')}`);
const auth = new Auth(storage);
await auth.ensureDefaults();
const humanKey = await auth.issue(HUMAN_ID);
const engine = new Engine(storage, runner, plugins);
engine.workFolders = new WorkFolders(engine, { data: dataDir, computer: 'abcd0123'.repeat(4), settleMs: 150, settleMaxMs: 1200 });
const reads = new Reads(engine);
const generations = new Generations(engine, reads);
const concepts = new ConceptScreens(engine, reads);
const doc = (await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: 'Video check', plugin: 'aic.video' })).documentId;
const ai = { documentId: doc, participant: AI_ID, tool: { name: 'check' } };
let reqNo = 0;
const latest = () => storage.transaction(doc, async (tx) => (await tx.latestRevision()));
async function aiApply(steps) {
  const r = await engine.apply(ai, { requestId: `ai-${(reqNo += 1)}`, base: await latest(), steps });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}
const screen = async () => { const r = await reads.readConcept(ai, null, null, { forScreen: true }); return r.withOthers ?? r.body; };
const readSelection = async () => (await generations.readAnySelection(ai, null)).text;
const currentSelection = () => storage.transaction(doc, (tx) => tx.currentConceptSelection(HUMAN_ID));
const server = await startCoreServer({ engine, auth, plugins, port: PORT, language: 'en' });

// ---- 브라우저 ----
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', '--autoplay-policy=no-user-gesture-required', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, 'about:blank'], { stdio: 'ignore' });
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
  const timer = setTimeout(() => { waits.delete(i); reject(new Error(`${method}: no answer in 15s`)); }, 15000);
  waits.set(i, (m) => { clearTimeout(timer); if (m.error) reject(new Error(`${method}: ${m.error.message}`)); else resolve(m.result); });
  ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
});
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) { waits.get(m.id)?.(m); waits.delete(m.id); return; }
  if (m.method === 'Target.attachedToTarget') {
    const s = m.params.sessionId;
    sessions.add(s);
    for (const x of ['Runtime.enable', 'Log.enable', 'Page.enable']) send(x, {}, s).catch(() => {});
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
await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });

async function waitFor(fn, what, ms = 10000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(120);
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
        if (/Cannot find|No frame|not found|no answer/i.test(e.message)) continue;
        throw e;
      }
    }
  }
  throw new Error('frame 을 찾지 못했다');
}
const frame = (expr) => inFrame((f) => /\/plugin\/aic\.video\/ui\//.test(f.url), expr);
const framePos = () => main(`(() => { const b = document.getElementById('view').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
const mouse = (type, p, modifiers = 0) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, modifiers });
async function clickAt(q, modifiers = 0) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, buttons: 0 }); await mouse('mousePressed', q, modifiers); await mouse('mouseReleased', q, modifiers); await sleep(150); }
async function dragPage(p, q) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, buttons: 0 });
  await mouse('mousePressed', p);
  await sleep(60);
  for (let i = 1; i <= 8; i += 1) await mouse('mouseMoved', { x: p.x + ((q.x - p.x) * i) / 8, y: p.y + ((q.y - p.y) * i) / 8 });
  await mouse('mouseReleased', q);
  await sleep(250);
}
async function pluginPoint(selectorExpr, what, at = 0.5, v = 0.5) {
  const b = await waitFor(() => frame(`(() => { const b = ${selectorExpr}; if (!b || b.disabled || b.hidden) return null; b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); return r.width > 0 ? { x: r.left + r.width * ${at}, y: r.top + r.height * ${v} } : null; })()`), what);
  const f = await framePos();
  return { x: f.x + b.x, y: f.y + b.y };
}
const buttonExpr = (label) => `[...document.querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(label)} || x.getAttribute('aria-label') === ${JSON.stringify(label)})`;
const clickButton = async (label) => clickAt(await pluginPoint(buttonExpr(label), `${label} 버튼`));
const key = async (k, code) => { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code, text: type === 'keyDown' && k.length === 1 ? k : undefined }); await sleep(120); };
const drawn = async () => JSON.parse((await frame(`document.documentElement.getAttribute('data-video-drawn')`)) ?? 'null');
const talkText = () => frame(`document.getElementById('talkBar').hidden ? '' : document.getElementById('talkBar').innerText`);
/** 미리 보기 캔버스의 한 점(완성 화면의 픽셀)의 색. */
const pixel = (x, y) => frame(`(() => { const c = document.getElementById('preview'); const s = c.width / 1280; const d = c.getContext('2d').getImageData(Math.round(${x} * s), Math.round(${y} * s), 1, 1).data; return [d[0], d[1], d[2]]; })()`);
const waitIdle = async (what) => waitFor(async () => { const d = await drawn(); return d && !d.playing && d.items.every((c) => d.shown.includes(c)) ? d : null; }, what, 15000);
const seekTo = async (sec) => frame(`(() => { const s = [...document.querySelectorAll('[data-lane="ruler"]')][0]; return s ? true : false; })()`).then(async () => {
  // 눈금 줄을 눌러 그 시각으로 간다(장면 단위로 맞는다)
  const total = (await screen()).length;
  const axis = Math.max(1, total * 1.04);
  const p = await pluginPoint(`document.querySelector('[data-lane="ruler"]')`, '눈금 줄', Math.min(0.999, sec / axis), 0.8);
  await clickAt(p);
});
const shot = async (name) => {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  const s = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, name), Buffer.from(s.data, 'base64'));
};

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

await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });

await step('화면이 뜬다: 빈 작업이라 넣는 법을 알리고, 위쪽 줄의 아이콘에 이름이 있다', async () => {
  await waitFor(() => frame(`!document.getElementById('main').hidden && !document.getElementById('empty').hidden`), '빈 화면', 20000);
  const icons = await frame(`[...document.querySelectorAll('#bar button.icon')].filter((b) => !b.hidden).map((b) => b.getAttribute('aria-label'))`);
  assert.ok(icons.includes('Add a video, picture or sound') && icons.includes('Next frame (. or Right)') && icons.includes('Draw a box on the picture'), JSON.stringify(icons));
});

let src = null;
await step('사람이 mp4 를 미리 보기에 끌어다 놓으면 작업 폴더의 파일이 되고 source.add 가 저장되며, 화면이 영상을 열어 source.probe 로 길이, 크기, fps, 소리를 적는다', async () => {
  await frame(`(() => { const b = Uint8Array.from(atob(${JSON.stringify(mp4Bytes.toString('base64'))}), (c) => c.charCodeAt(0)); const f = new File([b], 'test.mp4', { type: 'video/mp4' }); const dt = new DataTransfer(); dt.items.add(f); document.getElementById('stage').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); return true; })()`);
  const s = await waitFor(async () => { const x = (await screen()).sources[0]; return x && x.meta ? x : null; }, 'source.probe', 30000);
  src = s;
  const files = await storage.transaction(doc, (tx) => tx.workFiles());
  const row = files.find((r) => r.id === s.file);
  assert.equal(row.location, 'folder', '작업 폴더의 파일이다');
  assert.equal(row.mediaType, 'video/mp4');
  assert.ok(Math.abs(s.meta.duration - 4) < 0.1, `길이 ${s.meta.duration}`);
  assert.deepEqual([s.meta.width, s.meta.height], [320, 240]);
  assert.equal(s.meta.fps, 30, `fps ${s.meta.fps}`);
  assert.equal(s.meta.hasAudio, true, `소리 ${s.meta.hasAudio}`);
  console.log(`  원본 ${s.id} ${s.file} ${JSON.stringify(s.meta)}, 폴더 경로 ${row.path}`);
});

await step('AI 가 클립 둘, 장면 전환, 키프레임, 효과, 글자를 넣으면 캔버스에 그려진다: 첫 클립은 색이 있고, 회색 효과의 둘째 클립은 회색이고, 초록 띠의 글자가 그 자리에 보인다', async () => {
  assert.ok(src, '앞 단계의 원본');
  await aiApply([
    { op: 'clip.add', as: '$a', input: { source: src.id, in: 0, out: 2 } },
    { op: 'clip.add', as: '$b', input: { source: src.id, in: 2.5, out: 4 } },
    { op: 'transition.set', input: { before: '$a', kind: 'crossfade', length: 0.4 } },
    { op: 'key.set', input: { target: '$a', at: 0, scale: 1 } },
    { op: 'key.set', input: { target: '$a', at: 1.8, scale: 1.4, ease: 'ease-in' } },
    { op: 'effect.add', input: { clip: '$b', kind: 'grayscale', amount: 1 } },
    { op: 'text.add', input: { text: 'HELLO', start: 0, length: 1, y: 100, size: 60, color: '#ffffff', box: { color: '#00ff00', padding: 10 } } },
  ]);
  const s = await screen();
  assert.equal(s.cp.clips.length, 3);
  // 0.5초: 첫 클립과 글자
  await seekTo(0.5);
  const d1 = await waitIdle('0.5초가 그려짐');
  assert.ok(d1.items.length === 2 && d1.shown.length === 2, JSON.stringify(d1));
  const green = await pixel(640, 100 - 30);
  assert.ok(green[1] > 180 && green[0] < 90 && green[2] < 90, `글자 뒤의 초록 띠: ${green}`);
  // testsrc 는 색이 많다. 가운데 가로줄에서 색이 진한 점을 찾는다
  const row = await frame(`(() => { const c = document.getElementById('preview'); const s = c.width / 1280; const d = c.getContext('2d').getImageData(0, Math.round(360 * s), c.width, 1).data; let best = 0; for (let i = 0; i < d.length; i += 4) best = Math.max(best, Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2])); return best; })()`);
  assert.ok(row > 100, `첫 클립은 색이 있다(${row})`);
  // 3초: 둘째 클립(회색)
  await seekTo(3);
  const d2 = await waitIdle('3초가 그려짐');
  assert.deepEqual(d2.items.length, 1, JSON.stringify(d2));
  const gray = await frame(`(() => { const c = document.getElementById('preview'); const s = c.width / 1280; const d = c.getContext('2d').getImageData(0, Math.round(360 * s), c.width, 1).data; let best = 0; for (let i = 0; i < d.length; i += 4) best = Math.max(best, Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2])); return best; })()`);
  assert.ok(gray < 25, `둘째 클립은 회색이다(가장 진한 색의 차 ${gray})`);
  // AI 가 바꾼 클립은 점선이다
  assert.ok(await frame(`document.querySelectorAll('#tlInner .clip.ai').length >= 2`), 'AI 가 바꾼 클립의 점선');
  console.log(`  0.5초 초록 ${green}, 색 차 ${row}; 3초 색 차 ${gray}`);
  await shot('video-edit.png');
});

await step('정지 장면이 저절로 뜬다: 클립마다 in, 가운데, out 과 10초 간격의 원본 장면이 작업의 파일로 올라가 frame 이 된다', async () => {
  const s = await waitFor(async () => { const x = await screen(); return x.frames.filter((f) => f.why === 'auto').length >= 6 ? x : null; }, '저절로 뜬 정지 장면', 30000);
  const autos = s.frames.filter((f) => f.why === 'auto');
  assert.ok(autos.every((f) => f.source === src.id && f.width === 320 && f.height === 240), JSON.stringify(autos.slice(0, 2)));
  const keys = new Set(autos.map((f) => Math.floor(f.at * 30)));
  assert.equal(keys.size, autos.length, '같은 장면을 두 번 뜨지 않는다');
  // 사람의 화면이 올린 정지 장면은 AI 가 합친 뒤에 AI 의 상태에 든다(aiGuide 가 권하는 대로 빈 조작으로 합친다)
  await aiApply([]);
  const text = (await reads.readConcept(ai, null)).text;
  assert.match(text, /frames: in fr\d+, middle fr\d+, out fr\d+/);
  console.log(`  저절로 뜬 정지 장면 ${autos.length}장: ${autos.map((f) => f.at).join(', ')}`);
});

await step('장면 넘기기: 마침표와 쉼표로 한 장면씩 앞뒤로 간다', async () => {
  await seekTo(1);
  const d0 = await waitIdle('1초');
  await clickAt(await pluginPoint(`document.querySelector('#timeline')`, '시간 막대', 0.5, 0.95));
  const d1 = await waitIdle('다시 그림');
  await key('.', 'Period');
  const a = await waitFor(async () => { const d = await drawn(); return d.frame === d1.frame + 1 ? d : null; }, '다음 장면');
  await key(',', 'Comma');
  await key(',', 'Comma');
  const b = await waitFor(async () => { const d = await drawn(); return d.frame === d1.frame - 1 ? d : null; }, '앞 장면 둘');
  console.log(`  장면 ${d0.frame} → 누른 곳 ${d1.frame} → ${a.frame} → ${b.frame}`);
});

let sel = null;
await step('구간을 끌어 고르고 네모를 그린 뒤 말과 함께 보내면, 합성한 장면에 영역을 그려 올리고 선택에 넣으며, AI 가 read_selection 으로 구간, 원본 시각, 원본 픽셀을 읽는다', async () => {
  const r1 = await pluginPoint(`document.querySelector('[data-lane="ruler"]')`, '눈금 줄', 0.12, 0.8);
  const r2 = await pluginPoint(`document.querySelector('[data-lane="ruler"]')`, '눈금 줄', 0.3, 0.8);
  await dragPage(r1, r2);
  await waitFor(async () => /\(\d+ frames\)/.test(await talkText()), '구간을 고름');
  await clickButton('Draw a box on the picture');
  const a = await pluginPoint(`document.getElementById('overlay')`, '미리 보기', 0.4, 0.4);
  const b = await pluginPoint(`document.getElementById('overlay')`, '미리 보기', 0.6, 0.6);
  await dragPage(a, b);
  await waitFor(async () => /region over the range/.test(await talkText()), '영역을 그림');
  await clickAt(await pluginPoint(`document.querySelector('#talkBar input[type=text]')`, '할 말 칸'));
  await send('Input.insertText', { text: '여기를 흐리게' });
  await clickButton('Send to AI');
  sel = await waitFor(async () => { const x = await currentSelection(); return x && x.said === '여기를 흐리게' ? x : null; }, '코어에 보관된 선택', 30000);
  const p = sel.payload;
  assert.equal(p.kind, 'aic.video/selection-1');
  assert.ok(p.range && p.range.to > p.range.from, JSON.stringify(p));
  assert.ok(Math.abs(p.range.from * 30 - Math.round(p.range.from * 30)) < 0.05, `구간이 장면에 맞는다(${p.range.from})`);
  assert.equal(p.regions.length, 1);
  assert.equal(p.regions[0].shape, 'rect');
  assert.ok(Math.abs(p.regions[0].x - 512) < 20 && Math.abs(p.regions[0].w - 256) < 25, JSON.stringify(p.regions[0]));
  assert.equal(p.frames.length, 3, '구간의 처음, 가운데, 끝');
  const s = await screen();
  const frames = p.frames.map((id) => s.frames.find((f) => f.id === id));
  assert.ok(frames.every((f) => f && f.why === 'selection' && f.source === null && /^[0-9a-f]{8}$/.test(f.digest) && Array.isArray(f.region)), JSON.stringify(frames));
  const text = await readSelection();
  assert.match(text, /여기를 흐리게/);
  assert.match(text, /Selected time range: /);
  assert.match(text, /Region drawn while the range was selected/);
  assert.match(text, /source pixel x [\d.]+, y [\d.]+/);
  assert.match(text, /read_content view \{ "frame": "<id>" \}/);
  console.log(`  보낸 구간 ${p.range.from}s~${p.range.to}s, 영역 ${JSON.stringify(p.regions[0])}, 정지 장면 ${p.frames.join(', ')}`);
  console.log(text.split('\n').slice(0, 14).map((l) => `    ${l}`).join('\n'));
});

await step('AI 가 read_content 로 보낸 정지 장면과 한 순간을 읽는다(그림이 붙는다)', async () => {
  const id = sel.payload.frames[0];
  await aiApply([]);
  const items = await concepts.readContent(ai, { view: { frame: id } });
  const kinds = items.map((x) => x.type);
  assert.ok(kinds.includes('image'), JSON.stringify(kinds));
  const at = await concepts.readContent(ai, { view: { at: 1 } });
  assert.ok(at.filter((x) => x.type === 'image').length >= 2, `한 순간: 합성 그림과 원본 장면(${at.map((x) => x.type).join(', ')})`);
  assert.match(at.map((x) => x.text ?? '').join('\n'), /source time 1\.0\d+s/);
});

await step('AI 가 want.add 로 장면을 청하면 열린 화면이 떠서 채운다(원본 장면과 완성 영상의 장면)', async () => {
  await aiApply([{ op: 'want.add', input: { source: src.id, at: 3.3 } }, { op: 'want.add', input: { at: 1.5 } }]);
  const s = await waitFor(async () => { const x = await screen(); return x.wants.length === 0 && x.frames.filter((f) => f.why === 'want').length === 2 ? x : null; }, '요청이 채워짐', 30000);
  const w = s.frames.filter((f) => f.why === 'want');
  assert.ok(w.some((f) => f.source === src.id && Math.abs(f.at - 3.3167) < 0.02 && f.width === 320), JSON.stringify(w));
  assert.ok(w.some((f) => f.source === null && f.at === 1.5 && f.width === 640 && f.height === 360), JSON.stringify(w));
});

if (shots) {
  try {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await sleep(500);
    await shot('video-dark.png');
    await send('Emulation.setEmulatedMedia', { features: [] });
  } catch { /* 사진만 못 찍는다 */ }
}

await step('사람이 AIC 화면의 언어를 한국어로 바꾸면 다시 연 플러그인 화면의 글이 한국어다', async () => {
  const res = await fetch(`${server.url}/api/settings/language`, { method: 'POST', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ language: 'ko' }) });
  assert.equal(res.status, 200);
  const ko = () => frame(`document.documentElement.lang === 'ko' && !document.getElementById('main').hidden`);
  try { await waitFor(ko, '한국어 화면', 8000); } catch { await send('Page.reload', { ignoreCache: true }); await waitFor(ko, '다시 연 한국어 화면', 15000); }
  assert.equal(await frame(`document.querySelector('#bar button[aria-label="재생(Space)"]') !== null`), true);
  await shot('video-ko.png');
});

for (const r of results) console.log(r);
if (problems.length) { console.log(`브라우저 오류 ${problems.length}개:\n${problems.join('\n')}`); process.exitCode = 1; }
await Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]);
ws.close();
browser.kill();
await server.close();
await storage.close();
stopPngRenderer();
await sleep(300);
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch {}
process.exit(process.exitCode ?? 0);
