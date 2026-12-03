// 실제 코어와 실제 호스트 화면으로 동영상 화면을 눌러 본다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-video/check/core.check.mjs
// 코어는 이 프로세스 안에서 임시 data 폴더의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다. 포트는 AIC_PORT, 기본 4561 과 그 다음).
// 작업 폴더를 쓰므로(engine.workFolders) 화면의 addFile 이 10MB 를 넘는 파일을 그 화면의 폴더(aic-screens/aic.video/<인스턴스 id>/)에 쓰고 readFile({ original: true }) 가 Blob 을 준다. 10MB
// 까지의 파일은 DB 에 두고 readFile 이 dataUrl 을 준다(work-folder.md 15절 1번, 2번). 이 검사의 영상은 작아서 DB 에 든다.
// 시험 영상은 ffmpeg 로 만든다(4초, 320x240, 30 fps, testsrc 와 440 Hz 사인파, H.264 + AAC). ffmpeg 가 없으면 2 로 끝난다.
// 논리는 src/logic.ts 를 메모리 안에서 묶어 올린다. AI 의 조작과 read_selection, read_content 는 코어의 Engine, Generations,
// ConceptScreens 를 직접 부른다. 사람의 일은 화면에 끌어다 놓기, 누르기, 끌기, 글자 치기로 한다.
// Edge 나 Chrome 이 필요하다(AIC_BROWSER). 화면 사진을 남기려면 AIC_SHOTS 에 폴더를 적는다.
// 2단계(완성 mp4): 사람이 [MP4 만들기]를 누르면 화면이 WebCodecs 로 만든 파일을 ffprobe 로 보고, 장면 셋의 평균 색을 미리 보기와 견주며,
// [내려받기]가 파일을 내려받는지, AI 가 ffmpeg 로 만든 파일의 render.set 이 받아지는지 본다. AIC_VIDEO_LONG 에 초를 적으면(예: 60)
// 그 길이의 1280x720, 30 fps 영상으로 만드는 빠르기와 메모리도 잰다.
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
import { WorkFiles } from '../../core/src/files/files.ts';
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
  // 검사의 코어는 사용 통계를 두지 않아(startCoreServer 에 usage 가 없다) AIC 화면이 읽는 /api/usage-stats 가 404 다. 플러그인과 상관없다
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon|\/api\/usage-stats$/.test(m.params.entry.url ?? '')) problems.push(`${m.params.entry.text}${m.params.entry.url ? ` (${m.params.entry.url})` : ''}`);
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

await step('작업 폴더가 꼭 있어야 하는 화면(manifest 의 workFolder: "required", 코어 0591645)이라, 화면을 올리기 전에 AIC 가 작업 폴더 창을 띄우고 [Use the default folder]를 누르면 기본 폴더로 정한 뒤 화면을 올린다', async () => {
  // 이 검사는 엔진으로 작업을 만들어 아직 폴더가 없다(MCP 로 AI 가 시작한 작업이면 코어가 기본 폴더를 정해 두고 사람에게 한 번 묻는다)
  await waitFor(() => main(`document.querySelector('[data-folder-required]') !== null`), '작업 폴더 창', 20000);
  assert.equal(await frame(`1`).then(() => 'loaded', () => 'not loaded'), 'not loaded', '창이 떠 있는 동안 플러그인 화면은 올라가지 않는다');
  const at = await main(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Use the default folder'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  assert.ok(at, '[Use the default folder] 버튼');
  await clickAt(at);
  await waitFor(() => frame(`1`).then(() => true, () => false), '창을 닫은 뒤 올라간 플러그인 화면', 20000);
  assert.equal(await engine.workFolders.unchosenFor(doc), false, '사람이 고른 것으로 적힌다');
  console.log(`  작업 폴더 ${await engine.workFolders.ensure(doc)}`);
});

await step('화면이 뜬다: 빈 작업이라 넣는 법을 알리고, 위쪽 줄의 아이콘에 이름이 있다', async () => {
  await waitFor(() => frame(`!document.getElementById('main').hidden && !document.getElementById('empty').hidden`), '빈 화면', 20000);
  const icons = await frame(`[...document.querySelectorAll('#bar button.icon')].filter((b) => !b.hidden).map((b) => b.getAttribute('aria-label'))`);
  assert.ok(icons.includes('Add a video, picture or sound') && icons.includes('Next frame (. or Right)') && icons.includes('Draw a box on the picture'), JSON.stringify(icons));
});

let src = null;
await step('사람이 mp4 를 미리 보기에 끌어다 놓으면 작업의 파일(10MB 까지는 DB)이 되고 source.add 가 저장되며, 화면이 영상을 열어 source.probe 로 길이, 크기, fps, 소리를 적는다', async () => {
  await frame(`(() => { const b = Uint8Array.from(atob(${JSON.stringify(mp4Bytes.toString('base64'))}), (c) => c.charCodeAt(0)); const f = new File([b], 'test.mp4', { type: 'video/mp4' }); const dt = new DataTransfer(); dt.items.add(f); document.getElementById('stage').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); return true; })()`);
  const s = await waitFor(async () => { const x = (await screen()).sources[0]; return x && x.meta ? x : null; }, 'source.probe', 30000);
  src = s;
  const files = await storage.transaction(doc, (tx) => tx.workFiles());
  const row = files.find((r) => r.id === s.file);
  assert.equal(row.location, row.bytes > engine.fileLimits.largeBytes ? 'folder' : 'db', '10MB 까지는 DB, 넘으면 작업 폴더의 파일이다(work-folder.md 15절 1번, 2번)');
  assert.equal(row.mediaType, 'video/mp4');
  assert.ok(Math.abs(s.meta.duration - 4) < 0.1, `길이 ${s.meta.duration}`);
  assert.deepEqual([s.meta.width, s.meta.height], [320, 240]);
  assert.equal(s.meta.fps, 30, `fps ${s.meta.fps}`);
  assert.equal(s.meta.hasAudio, true, `소리 ${s.meta.hasAudio}`);
  console.log(`  원본 ${s.id} ${s.file} ${JSON.stringify(s.meta)}, ${row.location === 'folder' ? `폴더 경로 ${row.path}` : 'DB 의 파일'}`);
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

await step('AI 를 위한 정지 장면 칸에서 원본의 정지 장면을 차례로 누르면, 누를 때마다 그 장면이 보이는 시간 막대의 위치로 간다(첫 번만 가던 것을 고침)', async () => {
  const s = await screen();
  const fps = s.cp.fps;
  // 원본의 정지 장면 가운데 시간 막대의 클립이 쓰는 것과 그 장면이 보이는 완성 영상의 장면 번호
  const onTl = s.frames.filter((f) => f.source === src.id).map((f) => {
    const c = s.cp.clips.find((x) => x.source === f.source && f.at >= x.in - 1e-3 && f.at <= x.out + 1e-3);
    return c ? { f, k: Math.floor((c.start + Math.min((f.at - c.in) / c.speed, (c.out - c.in) / c.speed - 1e-3)) * fps + 1e-6) } : null;
  }).filter(Boolean);
  const picks = [onTl.find((x) => x.k > 3 && x.k < 50), onTl.find((x) => x.k >= 65)].filter(Boolean);
  assert.equal(picks.length, 2, `시간 막대 위의 원본 정지 장면 둘: ${JSON.stringify(onTl.map((x) => [x.f.id, x.f.at, x.k]))}`);
  await clickButton('Frames for the AI');
  await waitFor(async () => (await frame(`document.querySelectorAll('.thumbs figure').length`)) > 0, '정지 장면 칸');
  const order = [picks[0], picks[1], picks[0], picks[1]];
  const got = [];
  for (const p of order) {
    await clickAt(await pluginPoint(`document.querySelector('.thumbs img[alt="${p.f.id}"]').closest('figure')`, `정지 장면 ${p.f.id}`));
    const d = await waitFor(async () => { const x = await drawn(); return x && Math.abs(x.frame - p.k) <= 1 ? x : null; }, `${p.f.id} 의 장면 ${p.k}`);
    got.push(`${p.f.id}(${p.f.at}s) → ${d.frame}`);
  }
  await clickButton('Frames for the AI');
  console.log(`  ${got.join(', ')}`);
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

// ---- 2단계: 완성 mp4 ----

const ffprobe = (file) => {
  const r = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_type,codec_name,profile,width,height,r_frame_rate,nb_read_frames,duration,sample_rate,channels,color_space,color_range,color_primaries,color_transfer:format=duration,size', '-of', 'json', file], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffprobe: ${r.stderr}`);
  return JSON.parse(r.stdout);
};
// 색을 견주는 칸: 화면 전체의 평균과, 8x4 칸마다의 평균(장면이 어긋나면 움직이는 무늬와 글자 자리의 칸이 달라진다)
const GRID = [8, 4];
/** 픽셀(가로 w, 세로 h, 한 픽셀 step 바이트)에서 전체 평균 색과 칸마다의 평균 색. */
function colorsOf(d, w, h, step) {
  const [cols, rows] = GRID;
  const cells = Array.from({ length: cols * rows }, () => [0, 0, 0, 0]);
  const all = [0, 0, 0];
  for (let y = 0; y < h; y += 1) {
    const cy = Math.min(rows - 1, Math.floor((y * rows) / h));
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * step;
      const c = cells[cy * cols + Math.min(cols - 1, Math.floor((x * cols) / w))];
      for (let k = 0; k < 3; k += 1) { c[k] += d[i + k]; all[k] += d[i + k]; }
      c[3] += 1;
    }
  }
  const r1 = (v) => Math.round(v * 10) / 10;
  return { avg: all.map((v) => r1(v / (w * h))), cells: cells.map((c) => c.slice(0, 3).map((v) => r1(v / c[3]))) };
}
/** 미리 보기 캔버스의 색(RGBA 픽셀을 화면 안에서 같은 계산으로 줄인다). */
const previewColors = () => frame(`(() => { const GRID = ${JSON.stringify(GRID)}; ${colorsOf.toString()}; const c = document.getElementById('preview'); return colorsOf(c.getContext('2d').getImageData(0, 0, c.width, c.height).data, c.width, c.height, 4); })()`);
/** mp4 의 장면 k(0 부터)를 ffmpeg 로 꺼낸 색. */
function fileColors(file, k) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `select=eq(n\\,${k}),scale=320:180`, '-fps_mode', 'passthrough', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 26 });
  if (r.status !== 0 || r.stdout.length !== 320 * 180 * 3) throw new Error(`ffmpeg 가 장면 ${k} 를 꺼내지 못했다: ${String(r.stderr)}`);
  return colorsOf(r.stdout, 320, 180, 3);
}
const colorDiff = (a, b) => Math.max(...a.map((x, i) => Math.abs(x - b[i])));
/** 미리 보기를 장면 k 로 옮긴다: 눈금 줄을 눌러 가까이 간 뒤 마침표와 쉼표로 맞춘다. */
async function gotoFrame(k, fps = 30) {
  await seekTo(k / fps);
  for (let i = 0; i < 60; i += 1) {
    const d = await waitIdle(`장면 ${k}`);
    if (d.frame === k) return d;
    await key(d.frame < k ? '.' : ',', d.frame < k ? 'Period' : 'Comma');
  }
  throw new Error(`장면 ${k} 로 가지 못했다`);
}
const makeState = async () => JSON.parse((await frame(`document.documentElement.getAttribute('data-video-make')`)) ?? 'null');
/** [MP4 만들기]를 누르고 끝날 때까지 기다린다. 진행 막대가 보였는지와 끝의 상태를 낸다. */
async function pressMake(ms) {
  await waitFor(() => frame(`(() => { const b = ${buttonExpr('Make MP4')}; return Boolean(b && !b.hidden && !b.disabled); })()`), 'MP4 만들기 버튼', 20000);
  const started = Date.now();
  await clickButton('Make MP4');
  const bar = await waitFor(async () => (await frame(`!document.getElementById('makeBar').hidden`)) || ((await makeState())?.state === 'done'), '진행 막대', 10000);
  const end = await waitFor(async () => { const m = await makeState(); return m && (m.state === 'done' || m.state === 'failed' || m.state === 'cancelled') ? m : null; }, 'MP4 를 다 만듦', ms);
  assert.equal(end.state, 'done', `만들지 못했다: ${end.error}`);
  return { ...end, wall: Date.now() - started, bar };
}

let mp4Made = null;
/** 동영상 화면의 폴더(작업 폴더 안의 상대 경로 aic-screens/aic.video/<인스턴스 id>, 코어 f27ff49). AI 는 describe_document 의 screen_folder 로 받는다. */
async function videoScreenFolder() {
  const { folders } = await engine.workFolders.screenFolders(doc);
  const all = [...folders.values()];
  assert.equal(all.length, 1, JSON.stringify(all));
  assert.match(all[0], /^aic-screens\/aic\.video\/[^/]+$/);
  return all[0];
}
await step('AI 가 첫 클립을 두 배 빠르기로, 둘째 클립(회색 효과)을 거꾸로 바꾸고(글자와 장면 전환은 그대로) 사람이 MP4 만들기를 누르면, 진행 막대가 보이고 작업의 파일로 올린 파일(10MB 까지는 DB, 넘으면 aic-files/)을 render.set 으로 적으며 ffprobe 가 H.264, 소리, 크기, fps, 장면 수, 길이를 확인한다', async () => {
  const s0 = await screen();
  const [a, b] = s0.cp.clips.filter((c) => c.source).sort((x, y) => x.start - y.start);
  await aiApply([{ op: 'clip.update', input: { clip: a.id, speed: 2, ripple: true } }, { op: 'clip.update', input: { clip: b.id, reverse: true } }]);
  const s1 = await screen();
  assert.equal(s1.length, 2.5, `길이 ${s1.length}`);
  assert.equal(s1.cp.transitions.length, 1);
  assert.ok(s1.inactive.length === 0, '장면 전환이 쓰인다');
  assert.ok(Object.values(s1.cp.effects).flat().some((fx) => fx.kind === 'grayscale'));
  assert.ok(s1.cp.clips.some((c) => !c.source), '글자 클립');
  await aiApply([]);
  const end = await pressMake(120000);
  const s = await screen();
  assert.ok(s.render, 'render record');
  assert.equal(s.render.by, 'screen');
  assert.equal(s.render.digest, s.renderDigest, '지금 편집의 지문');
  assert.deepEqual([s.render.width, s.render.height, s.render.fps, s.render.duration], [1280, 720, 30, 2.5]);
  const files = await storage.transaction(doc, (tx) => tx.workFiles());
  const row = files.find((r) => r.id === s.render.file);
  assert.equal(row.mediaType, 'video/mp4');
  // 10MB 까지는 DB 에 두고 넘으면 이 화면의 폴더(aic-screens/aic.video/<인스턴스 id>/, 코어 f27ff49)에 둔다. DB 의 파일은 ffprobe 로 보려고 임시 파일로 꺼낸다
  let full;
  if (row.bytes > engine.fileLimits.largeBytes) {
    assert.equal(row.location, 'folder');
    assert.ok(row.path.startsWith(`${await videoScreenFolder()}/`) && row.path.endsWith('.mp4'), row.path);
    full = await engine.workFolders.fullPath(doc, row.path);
    assert.ok(full && fs.existsSync(full), `작업 폴더의 파일 ${full}`);
  } else {
    assert.equal(row.location, 'db');
    const bytes = await storage.transaction(doc, (tx) => tx.blobBytes(row.digest));
    assert.ok(bytes && bytes.length === row.bytes, 'DB 에 원본이 있다');
    full = path.join(tmp, 'made-from-db.mp4');
    fs.writeFileSync(full, bytes);
  }
  const probe = ffprobe(full);
  const v = probe.streams.find((x) => x.codec_type === 'video');
  const au = probe.streams.find((x) => x.codec_type === 'audio');
  assert.equal(v.codec_name, 'h264');
  assert.deepEqual([v.width, v.height, v.r_frame_rate], [1280, 720, '30/1']);
  assert.equal(Number(v.nb_read_frames), 75, `장면 수 ${v.nb_read_frames} (2.5초 x 30)`);
  assert.ok(Math.abs(Number(v.duration) - 2.5) <= 1 / 30 + 1e-6, `영상 길이 ${v.duration}`);
  assert.ok(au, '소리 트랙(440 Hz 사인파가 들린다)');
  assert.equal(au.codec_name, s.render.audio === 'opus' ? 'opus' : 'aac');
  assert.deepEqual([Number(au.sample_rate), au.channels], [48000, 2]);
  assert.ok(Math.abs(Number(probe.format.duration) - 2.5) <= 0.1, `파일 길이 ${probe.format.duration}`);
  // ffmpeg 로 처음부터 끝까지 풀어도 오류가 없다
  const dec = spawnSync('ffmpeg', ['-v', 'error', '-i', full, '-f', 'null', '-'], { encoding: 'utf8' });
  assert.equal(dec.status, 0, dec.stderr);
  assert.equal(dec.stderr.trim(), '', `풀 때의 오류: ${dec.stderr}`);
  // AI 의 글도 지금 편집과 같다고 적는다(사람의 화면이 적은 것을 AI 가 빈 조작으로 합친 뒤)
  await aiApply([]);
  const text = (await reads.readConcept(ai, null)).text;
  assert.match(text, /Finished mp4 \(rd1\): file file-\d+ \(.+\.mp4, \d+ bytes\), 1280x720 at 30 fps, 2\.5s, (AAC|Opus) sound, made by the person's screen with Make MP4.* UP TO DATE: it matches the current edit/);
  assert.equal(await frame(`document.querySelector('#bar .mp4').textContent`), 'MP4 up to date');
  mp4Made = { full, render: s.render };
  if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.copyFileSync(full, path.join(shots, 'made.mp4')); fs.copyFileSync(mp4, path.join(shots, 'source.mp4')); }
  console.log(`  만든 파일 ${row.path ?? `DB 의 ${row.id}`} ${probe.format.size} 바이트, 영상 ${end.codec} ${v.profile}, 색 ${v.color_space}/${v.color_range}/${v.color_primaries}/${v.color_transfer} (인코더 ${JSON.stringify(end.color)}), 소리 ${au.codec_name}, ${end.frames} 장면을 ${end.ms}ms(누른 뒤 ${end.wall}ms), JS 힙 최고 ${end.peakHeap ? Math.round(end.peakHeap / 1048576) : '?'}MB`);
  await shot('video-mp4.png');
});

await step('완성 mp4 의 장면 셋(두 배 빠르기 클립과 글자, 장면 전환의 가운데, 거꾸로 가는 회색 클립)의 평균 색이 같은 시각의 미리 보기와 압축의 차이 안에서 같다(전체와 8x4 칸마다)', async () => {
  assert.ok(mp4Made, '앞 단계의 파일');
  const rows = [];
  for (const k of [15, 30, 60]) {
    await gotoFrame(k);
    const p = await previewColors();
    const f = fileColors(mp4Made.full, k);
    if (shots) {
      // 견준 두 장면을 그림으로 남긴다(미리 보기 캔버스와 파일의 장면)
      const url = await frame(`document.getElementById('preview').toDataURL('image/png')`);
      fs.writeFileSync(path.join(shots, `mp4-preview-${k}.png`), Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
      spawnSync('ffmpeg', ['-y', '-v', 'error', '-i', mp4Made.full, '-vf', `select=eq(n\\,${k})`, '-fps_mode', 'passthrough', '-frames:v', '1', path.join(shots, `mp4-file-${k}.png`)]);
    }
    const whole = colorDiff(p.avg, f.avg);
    const diffs = p.cells.map((c, i) => colorDiff(c, f.cells[i]));
    const cell = Math.max(...diffs);
    const worst = diffs.indexOf(cell);
    // 옆 장면과는 칸이 얼마나 다른지(시험이 장면의 어긋남을 가려낼 수 있는지 보려고 적는다)
    const near = [-1, 1, 3].map((d) => `${d > 0 ? '+' : ''}${d}: ${Math.max(...p.cells.map((c, i) => colorDiff(c, fileColors(mp4Made.full, k + d).cells[i]))).toFixed(1)}`).join(', ');
    rows.push(`장면 ${k}: 전체 미리 보기 ${p.avg.join(',')}, 파일 ${f.avg.join(',')}, 전체 차 ${whole.toFixed(1)}, 칸의 가장 큰 차 ${cell.toFixed(1)} (칸 ${worst}: 미리 보기 ${p.cells[worst]}, 파일 ${f.cells[worst]}), 다른 장면의 파일과는 ${near}`);
  }
  console.log(rows.map((r) => `    ${r}`).join('\n'));
  // 압축의 차이는 칸마다 2.5 단계 안팎이었고, 한 장면 어긋나면 7 단계 넘게 달랐다(장면 15, 30). 그 사이로 둔다
  for (const r of rows) {
    const [, whole, cell] = /전체 차 ([\d.]+), 칸의 가장 큰 차 ([\d.]+)/.exec(r);
    assert.ok(Number(whole) <= 3, `평균 색이 다르다: ${r}`);
    assert.ok(Number(cell) <= 5, `칸 색이 다르다: ${r}`);
  }
  // 회색 클립은 파일에서도 회색이다(채널 차가 작다)
  const g = fileColors(mp4Made.full, 60).avg;
  assert.ok(Math.max(...g) - Math.min(...g) < 6, `장면 60 은 회색이다: ${g}`);
});

await step('[폴더에 저장]을 누르면 호스트의 downloadFile 이 그 파일을 원본 그대로 이 화면의 폴더(aic-screens/aic.video/<인스턴스 id>/)에 쓰고, 화면이 저장한 경로를 알린다(코어 f439925, f27ff49)', async () => {
  assert.ok(mp4Made, '앞 단계의 파일');
  // 폴더가 없으면 호스트가 폴더를 정하는 창을 먼저 띄운다. 이 검사는 사람이 폴더를 정해 둔 것처럼 기본 폴더를 만든다
  const folder = await engine.workFolders.ensure(doc);
  assert.ok(folder, '작업 폴더');
  await clickButton('Save to folder');
  const toastText = await waitFor(async () => { const x = await frame(`document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent`); return /^Saved .+\.mp4 to the work folder: .+\.mp4$/.test(x) ? x : null; }, '저장했다는 알림', 20000);
  const rel = toastText.replace(/^Saved .+ to the work folder: /, '');
  const full = path.join(folder, ...rel.split('/'));
  assert.ok(fs.existsSync(full), `작업 폴더의 파일 ${full}`);
  assert.ok(Buffer.compare(fs.readFileSync(full), fs.readFileSync(mp4Made.full)) === 0, '바이트가 같다');
  // 사람이 저장한 것은 이 화면의 폴더에 쓴다. 이미 폴더에 있는 큰 파일은 복사하지 않고 그 경로(역시 이 화면의 폴더)를 준다
  const screenDir = await videoScreenFolder();
  assert.ok(rel.startsWith(`${screenDir}/`) && rel.endsWith('.mp4'), `${rel} 는 ${screenDir}/ 안`);
  console.log(`  저장한 파일 ${rel} ${fs.statSync(full).size} 바이트`);
});

await step('AI 가 ffmpeg 로 만든 mp4 를 작업 폴더에 두고 add_file 로 넣은 뒤 render.set { by: "ai" } 를 보내면 받아지고, 글과 화면이 AI 가 만든 것이라 알린다', async () => {
  // AI 는 aiGuide 대로 이 화면의 폴더(describe_document 의 screen_folder.full_path)에 쓴다
  const folder = await engine.workFolders.ensure(doc);
  assert.ok(folder, '작업 폴더');
  const screenDir = path.join(folder, ...(await videoScreenFolder()).split('/'));
  fs.mkdirSync(screenDir, { recursive: true });
  const out = path.join(screenDir, 'ai-made.mp4');
  const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=30:duration=2.5', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', out], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const added = await new WorkFiles(engine, reads).addLocal(ai, out, 'ai-made.mp4');
  engine.onNotice(doc, 'file', added.file.id); // MCP 의 add_file 처럼 사람의 화면에 알린다
  assert.equal(added.file.mediaType, 'video/mp4');
  // 10MB 를 넘으면 그 자리의 파일이고 full_path 가 있다. 10MB 까지는 DB 로 가져오고 full_path 가 없다(work-folder.md 15절 1번)
  if (added.file.bytes > engine.fileLimits.largeBytes) assert.ok(added.file.full_path, 'add_file 의 답에 full_path');
  else assert.deepEqual([added.file.location, added.file.full_path], ['db', undefined], 'DB 로 가져온 작은 파일');
  const res = await aiApply([{ op: 'render.set', input: { file: added.file.id, by: 'ai', width: 1280, height: 720, fps: 30, duration: 2.5, audio: 'aac' } }]);
  assert.match(res.summary ?? JSON.stringify(res), /Recorded the finished mp4 file-\d+, made by you: 1280x720 at 30 fps, 2\.5s, AAC sound\. It matches the current edit\. The previous file file-\d+ stays with the work\. Tell the person the file is ready: they can save it into the work folder with the save icon/);
  const text = (await reads.readConcept(ai, null)).text;
  assert.match(text, /Finished mp4 \(rd1\)( \*)?: file file-\d+ \(ai-made\.mp4, \d+ bytes\).* made by you \(the AI\) with your own tools from the edit text: it matches the preview only as far as you reproduced the edit\. UP TO DATE/);
  await waitFor(() => frame(`(document.querySelector('#bar .mp4').getAttribute('title') || '').includes('made by the AI')`), '화면이 AI 가 만든 파일이라 알림');
  console.log(`  AI 의 파일 ${added.file.id} ${added.file.full_path ?? `DB (${added.file.bytes} 바이트)`}`);
});

if (process.env.AIC_VIDEO_LONG) {
  const secs = Number(process.env.AIC_VIDEO_LONG);
  await step(`긴 영상(${secs}초, 1280x720, 30 fps, 소리 있음) 하나로 MP4 를 만드는 빠르기와 메모리`, async () => {
    const folder = await engine.workFolders.ensure(doc);
    const long = path.join(folder, 'long.mp4');
    const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc2=size=1280x720:rate=30:duration=${secs}`, '-f', 'lavfi', '-i', `sine=frequency=330:duration=${secs}`, '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', long], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const added = await new WorkFiles(engine, reads).addLocal(ai, long, 'long.mp4');
    engine.onNotice(doc, 'file', added.file.id);
    await aiApply([{ op: 'source.add', as: '$l', input: { file: added.file.id } }]);
    let src;
    try {
      src = await waitFor(async () => (await screen()).sources.find((x) => x.file === added.file.id && x.meta), '긴 영상의 probe', 90000);
    } catch (e) {
      await clickButton('Sources').catch(() => {});
      const why = await frame(`JSON.stringify({ sourceError: document.documentElement.getAttribute('data-video-source-error'), panel: document.getElementById('panel').innerText, error: document.getElementById('error').hidden ? null : document.getElementById('error').textContent, toast: document.getElementById('toast').hidden ? null : document.getElementById('toast').textContent, probe: document.documentElement.getAttribute('data-video-probe'), make: document.documentElement.getAttribute('data-video-make'), sources: [...document.querySelectorAll('#media video')].map((v) => [v.readyState, v.duration, v.videoWidth]) })`);
      throw new Error(`${e.message}: ${why}; ${JSON.stringify((await screen()).sources.map((x) => [x.id, x.file, x.meta]))}`);
    }
    const old = (await screen()).cp.clips.map((c) => c.id);
    await aiApply([{ op: 'clip.remove', input: { clips: old } }, { op: 'clip.add', input: { source: src.id, track: 'tk1', start: 0 } }]);
    await aiApply([]);
    // 이 검사의 브라우저(임시 프로필) 프로세스들의 메모리(working set 의 합)를 1.5초마다 잰다(Windows 만)
    const mem = [];
    const timer = process.platform === 'win32' ? setInterval(() => {
      const p = spawn('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "Name='msedge.exe' or Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(tmp)}*' } | Measure-Object -Property WorkingSetSize -Sum).Sum`], { stdio: ['ignore', 'pipe', 'ignore'] });
      let out = '';
      p.stdout.on('data', (d) => { out += d; });
      p.on('close', () => { const n = Number(out.trim()); if (n > 0) mem.push(n); });
    }, 1500) : null;
    const before = mem.length;
    let end;
    try { end = await pressMake(secs * 20000); } finally { if (timer) clearInterval(timer); }
    await sleep(500);
    const s = await screen();
    const full = await engine.workFolders.fullPath(doc, (await storage.transaction(doc, (tx) => tx.workFiles())).find((x) => x.id === s.render.file).path);
    const probe = ffprobe(full);
    const v = probe.streams.find((x) => x.codec_type === 'video');
    assert.equal(Number(v.nb_read_frames), Math.round(secs * 30));
    // 색 설명이 없는 HD 원본에서도 미리 보기와 같은 색인지(장면 하나)
    const k = Math.min(Math.round(secs * 30) - 1, 300);
    await gotoFrame(k);
    const p = await previewColors();
    const f = fileColors(full, k);
    const cell = Math.max(...p.cells.map((c, i) => colorDiff(c, f.cells[i])));
    if (shots) {
      const url = await frame(`document.getElementById('preview').toDataURL('image/png')`);
      fs.writeFileSync(path.join(shots, `long-preview-${k}.png`), Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
      spawnSync('ffmpeg', ['-y', '-v', 'error', '-i', full, '-vf', `select=eq(n\\,${k})`, '-fps_mode', 'passthrough', '-frames:v', '1', path.join(shots, `long-file-${k}.png`)]);
      fs.copyFileSync(long, path.join(shots, 'long-source.mp4'));
    }
    console.log(`  ${secs}초 ${end.frames} 장면을 ${end.ms}ms 에 만듦(${((end.frames * 1000) / end.ms).toFixed(1)} 장면/초, 실제 시간의 ${(end.ms / 1000 / secs).toFixed(2)}배), 파일 ${(Number(probe.format.size) / 1048576).toFixed(1)}MB, JS 힙 최고 ${end.peakHeap ? Math.round(end.peakHeap / 1048576) : '?'}MB, 브라우저 프로세스 메모리 ${mem.length ? `${Math.round(Math.min(...mem) / 1048576)}MB 에서 최고 ${Math.round(Math.max(...mem) / 1048576)}MB (${mem.length - before}번 잼)` : '재지 못함'}, 장면 ${k} 의 칸 색 차 ${cell.toFixed(1)}`);
    assert.ok(cell <= 5, `장면 ${k} 의 칸 색이 미리 보기와 다르다(${cell})`);
  });
}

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
