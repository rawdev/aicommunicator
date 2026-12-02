// 실제 코어와 실제 호스트 화면으로 효과음 화면을 눌러 본다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-sfx/check/core.check.mjs
// 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다. 포트는 AIC_PORT, 기본 4551 과 그 다음).
// 논리는 src/logic.ts 를 메모리 안에서 묶어 올린다(dist/ 는 논리의 build.mjs 가 맡으므로 쓰지 않는다).
// AI 의 조작과 read_selection 은 코어의 Engine 과 Generations 를 직접 부른다. 사람의 일은 모두 화면을 누르고 끌고 글자를 쳐서 한다.
// 소리는 headless Edge 가 sandbox iframe 안의 AudioContext 로 실제로 재생한다(--autoplay-policy=no-user-gesture-required). 재생한 값과
// 코어에 저장된 WAV 파일의 값이 같은지는 화면이 html 의 data-sfx-last 에 남기는 16비트 값의 지문으로 견준다.
// Edge 나 Chrome 이 필요하다(AIC_BROWSER). 화면 사진을 남기려면 AIC_SHOTS 에 폴더를 적는다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { AI_ID, Auth, Engine, HUMAN_ID, makePlugin, openStorage, PluginRunner, Reads } from '../../core/src/index.ts';
import { startCoreServer } from '../../core/src/host/server.ts';
import { Generations } from '../../core/src/generation/generation.ts';
import { PICK_LABEL } from '../../core/src/concept/concept.ts';
import { sfxReadWav, sfxRender, sfxWav } from '../src/synth.js';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.AIC_PORT ?? 4551);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-sfx-core-'));
const shots = process.env.AIC_SHOTS ?? null;

const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find((p) => fs.existsSync(p));
if (!browserPath) { console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다'); process.exit(2); }
for (const f of ['manifest.json', 'src/logic.ts']) if (!fs.existsSync(path.join(pluginDir, f))) { console.error(`논리가 아직 없다(${f}). 돌리지 못했다`); process.exit(2); }

/** 16비트 값의 지문(FNV-1a). 화면의 checksum 과 같은 계산이다. */
function checksum(ints) {
  let h = 0x811c9dc5;
  for (let i = 0; i < ints.length; i += 1) {
    h ^= ints[i] & 0xffff;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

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
const doc = (await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: 'Sound effects check', plugin: 'aic.sfx' })).documentId;
const ai = { documentId: doc, participant: AI_ID, tool: { name: 'check' } };
let reqNo = 0;
const latest = () => storage.transaction(doc, async (tx) => (await tx.latestRevision()));
async function aiApply(steps) {
  const r = await engine.apply(ai, { requestId: `ai-${(reqNo += 1)}`, base: await latest(), steps });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}
// 코어는 initialize 에 늘 {} 를 넘기므로 내장 샘플은 AI 가 sample.add 로 더한다(논리의 aiGuide 가 권하는 방법)
await aiApply([{ op: 'sample.add', input: { sample: 'retro' } }]);
// 사람이 화면에서 한 조작은 아직 공통 history 에 들지 않았을 수 있다. 다른 참여자의 변경까지 얹은 상태를 읽는다
const screen = async () => { const r = await reads.readConcept(ai, null, null, { forScreen: true }); return r.withOthers ?? r.body; };
const soundNamed = async (name) => (await screen()).sounds.find((s) => s.name === name);
const readSelection = async () => (await generations.readAnySelection(ai, null)).text;
const currentSelection = () => storage.transaction(doc, (tx) => tx.currentConceptSelection(HUMAN_ID));
const workFileRows = () => storage.transaction(doc, (tx) => tx.workFiles());
// 데이터 폴더 없이 켠 코어는 언어를 고르지 않았으면 한국어다. 아래 단계는 영어 화면을 보므로 영어로 켜고, 마지막 단계에서 한국어로 바꾼다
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
// 화면을 다시 열면 없어진 frame 의 세션에 보낸 부름은 답이 오지 않는다. 기다리다 멈추지 않게 10초가 지나면 실패로 본다
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const i = (seq += 1);
  const timer = setTimeout(() => { waits.delete(i); reject(new Error(`${method}: no answer in 10s`)); }, 10000);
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
// 화면의 downloadFile 로 받은 파일은 임시 폴더에 내려받는다. 브라우저 쪽 조종이 받지 않으면 옛 Page 쪽으로 정한다
const downloads = path.join(tmp, 'downloads');
fs.mkdirSync(downloads, { recursive: true });
await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads }).catch(() => send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads }));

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
        if (/Cannot find|No frame|not found|no answer/i.test(e.message)) continue;
        throw e;
      }
    }
  }
  throw new Error('frame 을 찾지 못했다');
}
const frame = (expr) => inFrame((f) => /\/plugin\/aic\.sfx\/ui\//.test(f.url), expr);
const framePos = () => main(`(() => { const b = document.getElementById('view').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
const mouse = (type, p, modifiers = 0, clickCount = 1) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount, modifiers });
async function clickAt(q, modifiers = 0) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, buttons: 0 }); await mouse('mousePressed', q, modifiers); await mouse('mouseReleased', q, modifiers); await sleep(150); }
async function doubleClickAt(q) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, buttons: 0 });
  await mouse('mousePressed', q, 0, 1);
  await mouse('mouseReleased', q, 0, 1);
  await mouse('mousePressed', q, 0, 2);
  await mouse('mouseReleased', q, 0, 2);
  await sleep(200);
}
async function dragPage(p, q) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, buttons: 0 });
  await mouse('mousePressed', p);
  await sleep(60);
  for (let i = 1; i <= 8; i += 1) await mouse('mouseMoved', { x: p.x + ((q.x - p.x) * i) / 8, y: p.y + ((q.y - p.y) * i) / 8 });
  await mouse('mouseReleased', q);
  await sleep(200);
}
/** 플러그인 화면 안의 요소에서 가로 비율 at, 세로 비율 v 의 곳(창의 위치). */
async function pluginPoint(selectorExpr, what, at = 0.5, v = 0.5) {
  const b = await waitFor(() => frame(`(() => { const b = ${selectorExpr}; if (!b || b.disabled || b.hidden) return null; b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); return r.width > 0 ? { x: r.left + r.width * ${at}, y: r.top + r.height * ${v} } : null; })()`), what);
  const f = await framePos();
  return { x: f.x + b.x, y: f.y + b.y };
}
// 아이콘 버튼은 글자가 없으므로 이름(aria-label)으로도 찾는다
const buttonExpr = (label) => `[...document.querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(label)} || x.getAttribute('aria-label') === ${JSON.stringify(label)})`;
const clickButton = async (label) => clickAt(await pluginPoint(buttonExpr(label), `${label} 버튼`));
const talkText = () => frame(`document.getElementById('talkBar').hidden ? '' : document.getElementById('talkBar').innerText`);
const timeText = () => frame(`document.querySelector('#bar .time').textContent`);
const lastHook = async () => JSON.parse((await frame(`document.documentElement.getAttribute('data-sfx-last')`)) ?? 'null');
const toastText = () => frame(`document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent`);
const drawnRev = () => main('drawnRev');
const waitDrawn = async (rev) => waitFor(async () => (await drawnRev()) === rev && (await main(`renderedRevs.has(${JSON.stringify(rev)})`)), `화면이 ${rev} 를 그림`, 15000);
const shot = async (name) => {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  const s = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, name), Buffer.from(s.data, 'base64'));
};

// 단계의 결과는 끝난 바로 그때도 적는다(도중에 멈춰도 어디까지 왔는지 남게)
const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push(`통과: ${name}`);
  } catch (e) {
    results.push(`실패: ${name}: ${e.message}`);
    process.exitCode = 1;
  }
  console.log(`  [${results.at(-1).slice(0, 2)}] ${name.slice(0, 40)}`);
}

await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });

await step('화면이 뜬다: 내장 샘플의 효과음 다섯이 목록에 나오고 첫 효과음의 파형과 층 막대가 그려진다', async () => {
  await waitFor(() => frame(`!document.getElementById('main').hidden && document.querySelectorAll('#list li').length === 5`), '효과음 목록', 15000);
  await waitDrawn(await latest());
  const s = await screen();
  assert.deepEqual(s.sounds.map((x) => x.name), ['Jump', 'Coin', 'Hit', 'Laser', 'Explosion']);
  assert.deepEqual(await frame(`[...document.querySelectorAll('#list .pick')].map((b) => b.textContent)`), ['Jump', 'Coin', 'Hit', 'Laser', 'Explosion']);
  assert.equal(await frame(`document.querySelector('#list li.current .pick').textContent`), 'Jump');
  const drawn = await frame(`(() => ({ peak: (document.querySelector('#waveSvg .wv-peak')?.getAttribute('d') ?? '').length, bars: document.querySelectorAll('#rows .bar').length, w: Math.round(document.getElementById('waveLane').getBoundingClientRect().width) }))()`);
  assert.ok(drawn.peak > 100, `파형이 그려졌다(${JSON.stringify(drawn)})`);
  assert.equal(drawn.bars, s.sounds[0].layers.length);
  // 간단한 화면: 위쪽 줄은 얇고 아이콘에는 이름이 있다
  const bar = await frame(`(() => { const b = document.getElementById('bar').getBoundingClientRect(); return { h: Math.round(b.height), icons: [...document.querySelectorAll('#bar button.icon')].map((x) => ({ label: x.getAttribute('aria-label'), title: x.getAttribute('title'), w: Math.round(x.getBoundingClientRect().width) })) }; })()`);
  assert.ok(bar.h <= 40, `위쪽 줄 높이 ${bar.h}`);
  assert.ok(bar.icons.length >= 7 && bar.icons.every((x) => x.label && x.title && x.w <= 30), JSON.stringify(bar.icons));
  await shot('sfx-start.png');
});

let explosion = null;
let played = null;
await step('효과음을 고르고 재생한다: 목록에서 누르면 보내는 칸이 뜨고 AI 가 고르기만 한 것으로 읽으며, sandbox iframe 의 AudioContext 가 돌고 재생 위치가 움직인다', async () => {
  explosion = await soundNamed('Explosion');
  await clickButton('Explosion');
  await waitFor(async () => (await talkText()).includes(`Explosion (${explosion.id})`), '보내는 칸에 고른 효과음');
  await waitFor(async () => { const t = await readSelection(); return t.includes(PICK_LABEL) && t.includes(explosion.id) ? t : null; }, '고르기만 한 것이 읽힘');
  await waitFor(async () => (await timeText()) === '0.00 / 1.10s', '열어 둔 효과음의 길이');
  await clickButton('Play');
  // 1.1초짜리라 재생 위치가 0 과 끝 사이에 머무는 때가 있다
  const moving = await waitFor(async () => { const x = await timeText(); const at = Number(x.split(' ')[0]); return at > 0.05 && at < 1.05 ? x : null; }, '재생 위치가 움직임', 5000);
  played = await lastHook();
  assert.equal(played.kind, 'play');
  assert.equal(played.sound, explosion.id);
  assert.equal(played.only, null);
  assert.equal(played.samples, Math.round(1.1 * 44100));
  await waitFor(async () => (await lastHook()).state === 'running', 'AudioContext 가 running 이다');
  played = await lastHook();
  // 끝까지 재생하면 재생 위치는 시작한 곳(0)으로 돌아간다
  await waitFor(async () => (await timeText()) === '0.00 / 1.10s' && (await frame(`document.querySelector('#bar [aria-label="Play"]') !== null`)), '재생이 끝남', 5000);
  console.log(`  재생 중의 위치: ${moving}, AudioContext ${played.state} ${played.rate} Hz, 표본 ${played.samples}개, 지문 ${played.sum}`);
});

let wavFile = null;
await step('WAV 저장: 화면이 만든 WAV 가 작업의 파일로 올라가 wav.set 으로 달리고, 코어에서 받은 그 파일의 값이 화면이 재생한 값과 표본 하나까지 같다. 이어서 downloadFile 로 사람 컴퓨터에 같은 바이트가 내려받아진다', async () => {
  assert.ok(played, '앞 단계에서 재생한 값이 있어야 한다');
  const files0 = (await workFileRows()).length;
  await clickButton('Save WAV');
  const s = await waitFor(async () => { const x = await soundNamed('Explosion'); return x.wav ? x : null; }, 'wav.set 저장', 15000);
  wavFile = s.wav.file;
  assert.match(wavFile, /^file-\d+$/);
  assert.equal(s.wav.digest, s.digest, '지금 소리의 WAV 다');
  const rows = await workFileRows();
  assert.equal(rows.length, files0 + 1);
  const row = rows.find((r) => r.id === wavFile);
  assert.deepEqual([row.fileName, row.mediaType, row.kind], ['Explosion.wav', 'audio/wav', 'other']);
  // 코어에서 파일의 바이트를 받는다(사람의 키로)
  const res = await fetch(`${server.url}/api/documents/${doc}/files/${wavFile}`, { headers: { authorization: `Bearer ${humanKey}` } });
  assert.equal(res.status, 200);
  const bytes = new Uint8Array(await res.arrayBuffer());
  // sfxWav 와 같은 모양: RIFF, WAVE, fmt (PCM, 한 채널, 44100, 16비트), data
  const view = new DataView(bytes.buffer);
  const tag = (at) => String.fromCharCode(...bytes.subarray(at, at + 4));
  assert.deepEqual([tag(0), tag(8), tag(12), tag(36)], ['RIFF', 'WAVE', 'fmt ', 'data']);
  assert.deepEqual([view.getUint32(4, true), view.getUint32(16, true), view.getUint16(20, true), view.getUint16(22, true), view.getUint32(24, true), view.getUint32(28, true), view.getUint16(32, true), view.getUint16(34, true), view.getUint32(40, true)], [bytes.length - 8, 16, 1, 1, 44100, 88200, 2, 16, bytes.length - 44]);
  const ints = new Int16Array((bytes.length - 44) / 2);
  for (let i = 0; i < ints.length; i += 1) ints[i] = view.getInt16(44 + i * 2, true);
  assert.equal(ints.length, played.samples, '표본 수가 같다');
  assert.equal(checksum(ints), played.sum, '저장한 파일의 16비트 값이 화면이 재생한 값과 같다');
  // 같은 합성 값으로 Node 에서 만든 WAV 와 바이트까지 같다
  const want = sfxWav(sfxRender(s, s.layers));
  assert.ok(Buffer.from(bytes).equals(Buffer.from(want)), 'Node 의 sfxWav(sfxRender(...)) 와 같은 바이트다');
  assert.equal(sfxReadWav(bytes).samples.length, played.samples);
  const made = await lastHook();
  assert.deepEqual([made.kind, made.sum], ['wav', played.sum]);
  await waitDrawn(await latest());
  await waitFor(() => frame(`document.querySelector('#list li.current .dot').classList.contains('ok')`), '목록의 WAV 점이 지금 소리와 같음');
  console.log(`  WAV ${wavFile}: ${bytes.length} 바이트, 표본 ${ints.length}개, 지문 ${checksum(ints)}`);
  // 호스트의 downloadFile: 효과음 이름의 .wav 로 원본 그대로 내려받는다. 출력 기록에는 남지 않는다
  const saved = path.join(downloads, 'Explosion.wav');
  await waitFor(() => fs.existsSync(saved) && fs.statSync(saved).size === bytes.length && !fs.readdirSync(downloads).some((f) => f.endsWith('.crdownload')), '내려받은 WAV', 20000);
  assert.ok(fs.readFileSync(saved).equals(Buffer.from(bytes)), '내려받은 WAV 가 코어의 파일과 바이트까지 같다');
  assert.deepEqual(fs.readdirSync(downloads), ['Explosion.wav']);
  await waitFor(async () => /Downloaded Explosion\.wav/.test(await frame(`document.getElementById('toast')?.textContent ?? ''`)), '내려받았다는 알림');
  const outs = await (await fetch(`${server.url}/api/documents/${doc}/outputs`, { headers: { authorization: `Bearer ${humanKey}` } })).json();
  assert.deepEqual(outs.outputs, [], '출력 기록에는 남지 않는다');
  console.log(`  내려받은 파일: ${fs.readdirSync(downloads).join(', ')} (${fs.statSync(saved).size} 바이트)`);
});

await step('파형을 끌어 구간을 고르고 말과 함께 보내면 코어에 선택이 보관되고, AI 가 read_selection 으로 그 구간과 말을 읽는다', async () => {
  const a = await pluginPoint(`document.getElementById('waveLane')`, '파형', 0.1, 0.5);
  const b = await pluginPoint(`document.getElementById('waveLane')`, '파형', 0.3, 0.5);
  await dragPage(a, b);
  await waitFor(async () => /Explosion \(sd\d+\), [\d.]+s~[\d.]+s/.test(await talkText()), '구간을 고름');
  await clickAt(await pluginPoint(`document.querySelector('#talkBar input[type=text]')`, '할 말 칸'));
  await send('Input.insertText', { text: '이 부분을 더 낮게' });
  await clickButton('Send to AI');
  const sel = await waitFor(async () => { const x = await currentSelection(); return x && x.said === '이 부분을 더 낮게' ? x : null; }, '코어에 보관된 선택');
  assert.equal(sel.payload.kind, 'aic.sfx/selection-1');
  assert.equal(sel.payload.sound, explosion.id);
  assert.ok(sel.payload.range && sel.payload.range.to > sel.payload.range.from, JSON.stringify(sel.payload));
  assert.equal(sel.payload.playing, false);
  assert.equal(sel.payload.at, sel.payload.range.from, '재생 위치는 구간의 처음이다');
  assert.deepEqual(sel.records, [explosion.id]);
  const text = await readSelection();
  assert.match(text, /이 부분을 더 낮게/);
  assert.ok(text.includes(explosion.id), text);
  assert.ok(text.includes(String(sel.payload.range.from)) && text.includes(String(sel.payload.range.to)), `선택 설명에 구간이 있다: ${text}`);
  await waitFor(async () => /sent \(sel\d+\)/.test(await talkText()), '보낸 표시');
  // 보냈다는 알림은 보내는 칸 아래에 뜬다(칸의 글과 버튼을 가리지 않는다)
  const place = await waitFor(() => frame(`(() => { const t = document.getElementById('toast'); if (t.hidden) return null; return { toast: Math.round(t.getBoundingClientRect().top), talk: Math.round(document.getElementById('talkBar').getBoundingClientRect().bottom) }; })()`), '보냈다는 알림');
  assert.ok(place.toast >= place.talk, `알림이 보내는 칸 아래에 있다(${JSON.stringify(place)})`);
  console.log(`  보낸 구간 ${sel.payload.range.from}s~${sel.payload.range.to}s`);
  await shot('sfx-sent.png');
});

await step('층 막대를 실제로 끌면 layer.set 이 저장되고, 막대를 누르면 곡선이 펼쳐지며, 곡선을 두 번 누르면 curve.set 으로 점이 더해진다', async () => {
  const before = await soundNamed('Explosion');
  const layer = before.layers[0];
  const lane = await frame(`(() => { const r = document.querySelector('#rows .bar[data-layer="${layer.id}"]').parentElement.getBoundingClientRect(); return { w: r.width }; })()`);
  // 막대의 가운데를 오른쪽으로 끈다
  const p = await pluginPoint(`document.querySelector('#rows .bar[data-layer="${layer.id}"]')`, '층 막대', 0.4, 0.5);
  await dragPage(p, { x: p.x + lane.w * 0.05, y: p.y });
  const moved = await waitFor(async () => { const l = (await soundNamed('Explosion')).layers[0]; return l.start !== layer.start ? l : null; }, 'layer.set 저장');
  assert.ok(moved.start > layer.start, `시작이 뒤로 갔다(${layer.start} → ${moved.start})`);
  await waitDrawn(await latest());
  // 막대를 누르면 그 층을 고르고 곡선을 펼친다
  const q = await pluginPoint(`document.querySelector('#rows .bar[data-layer="${layer.id}"]')`, '층 막대', 0.3, 0.5);
  await clickAt(q);
  await waitFor(() => frame(`!!document.querySelector('svg.cv[data-layer="${layer.id}"][data-curve="pitch"]')`), '곡선이 펼쳐짐');
  await waitFor(async () => (await talkText()).includes(layer.id), '보내는 칸에 고른 층');
  const n0 = moved.pitch.length;
  // 층이 차지하는 곳의 가운데를 두 번 누른다. 앞의 누르기가 포인터를 잡아도 그곳의 곡선에 점이 더해진다
  const span = await frame(`(() => { const r = document.querySelector('svg.cv[data-layer="${layer.id}"][data-curve="pitch"] .cv-span').getBoundingClientRect(); return { x: r.left + r.width * 0.55, y: r.top + r.height * 0.4 }; })()`);
  const f = await framePos();
  await doubleClickAt({ x: f.x + span.x, y: f.y + span.y });
  const added = await waitFor(async () => { const l = (await soundNamed('Explosion')).layers[0]; return l.pitch.length === n0 + 1 ? l : null; }, 'curve.set 으로 점이 더해짐');
  await waitDrawn(await latest());
  assert.equal(await frame(`document.querySelectorAll('svg.cv[data-layer="${layer.id}"][data-curve="pitch"] circle').length`), added.pitch.length);
  await waitFor(async () => /point \d+ of the (Pitch|Noise rate) of/.test(await talkText()), '더한 점을 고름');
  // 소리가 바뀌었으므로 WAV 는 옛 소리가 된다
  await waitFor(() => frame(`document.querySelector('#list li.current .dot').classList.contains('old')`), 'WAV 점이 옛 소리');
  await shot('sfx-curves.png');
});

await step('AI 가 고친 것이 사람 화면에 그려진다', async () => {
  const s = await soundNamed('Explosion');
  await aiApply([{ op: 'mark.add', input: { sound: s.id, name: 'boom', from: 0, to: 0.2 } }]);
  await waitDrawn(await latest());
  await waitFor(() => frame(`[...document.querySelectorAll('#ruler .mk')].some((e) => e.textContent === 'boom')`), '이름 붙은 시간이 보임');
});

if (shots) {
  try {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await sleep(400);
    await shot('sfx-dark.png');
    await send('Emulation.setEmulatedMedia', { features: [] });
  } catch { /* 사진만 못 찍는다 */ }
}

await step('사람이 AIC 화면의 언어를 한국어로 바꾸면 다시 연 플러그인 화면의 글이 한국어이고, 보낸 선택 내용은 그대로다', async () => {
  const res = await fetch(`${server.url}/api/settings/language`, { method: 'POST', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ language: 'ko' }) });
  assert.equal(res.status, 200);
  // 호스트는 언어가 바뀌었다는 알림을 받으면 스스로 다시 연다. 같은 주소로 또 열면 그 다시 열기와 겹치므로 기다리고, 오지 않을 때만 다시 연다
  const koScreen = () => frame(`document.documentElement.lang === 'ko' && document.querySelectorAll('#list li').length === 5`);
  try {
    await waitFor(koScreen, '호스트가 스스로 다시 연 한국어 화면', 8000);
  } catch {
    await send('Page.reload', { ignoreCache: true });
    await waitFor(koScreen, '한국어로 다시 연 플러그인 화면', 15000);
  }
  assert.deepEqual(await frame(`[...document.querySelectorAll('#bar button.icon')].slice(0, 4).map((b) => b.getAttribute('aria-label'))`), ['효과음 목록', '재생', '처음으로', '고른 층만 듣기']);
  assert.equal(await frame(`document.querySelector('#list h2').textContent`), '효과음 5개');
  await clickButton('Coin');
  const coin = await soundNamed('Coin');
  await waitFor(async () => (await talkText()).startsWith(`고른 것: Coin (${coin.id})`), '보내는 칸이 한국어로 뜸');
  assert.equal(await frame(`document.querySelector('#talkBar .btn.primary').textContent`), 'AI 에게 보내기');
  await clickButton('AI 에게 보내기');
  const sel = await waitFor(async () => { const x = await currentSelection(); return x && x.payload.sound === coin.id ? x : null; }, '한국어 화면이 보낸 선택');
  assert.equal(sel.payload.kind, 'aic.sfx/selection-1');
  await waitFor(async () => /보냄\(sel\d+\)/.test(await talkText()), '보낸 표시가 한국어로 보임');
  await sleep(300);
  await shot('sfx-ko.png');
});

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
