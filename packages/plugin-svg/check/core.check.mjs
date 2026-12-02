// 실제 코어와 실제 호스트 화면으로 SVG 그림 화면의 버튼을 눌러 본다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-svg/check/core.check.mjs
// 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다. 포트는 AIC_PORT, 기본 4491).
// AI 의 조작과 read_selection 은 코어의 Engine 과 Generations 를 직접 부른다. 사람의 일은 모두 화면을 눌러서 한다.
// Edge 나 Chrome 이 필요하다(AIC_BROWSER). 화면 사진을 남기려면 AIC_SHOTS 에 폴더를 적는다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, PluginRunner, Reads } from '../../core/src/index.ts';
import { startCoreServer } from '../../core/src/host/server.ts';
import { Generations } from '../../core/src/generation/generation.ts';
import '../src/load.ts';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.AIC_PORT ?? 4491);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-svg-core-'));
const downloads = path.join(tmp, 'downloads');
fs.mkdirSync(downloads);
const shots = process.env.AIC_SHOTS ?? null;

const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find((p) => fs.existsSync(p));
if (!browserPath) { console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다'); process.exit(2); }

// ---- 코어 ----
const runner = await PluginRunner.create();
const plugin = runner.load(pluginDir);
const plugins = new Map([[plugin.manifest.id, plugin]]);
const storage = await openStorage('sqlite::memory:');
const auth = new Auth(storage);
await auth.ensureDefaults();
const humanKey = await auth.issue(HUMAN_ID);
const engine = new Engine(storage, runner, plugins);
const reads = new Reads(engine);
const generations = new Generations(engine, reads);
const made = await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: '그림 확인', plugin: 'aic.svg' });
const doc = made.documentId;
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
const partNamed = async (name) => (await screen()).parts.find((p) => p.name === name);
const readSelection = async () => (await generations.readAnySelection(ai, null)).text;
const currentSelection = () => storage.transaction(doc, (tx) => tx.currentConceptSelection(HUMAN_ID));
// 데이터 폴더 없이 띄운 코어는 언어를 고르지 않으면 한국어로 답하므로, 이 점검이 보는 영어 화면 글에 맞춰 영어로 정한다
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
    send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false }, s).catch(() => {});
  }
  if (m.method === 'Target.detachedFromTarget') sessions.delete(m.params.sessionId);
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon/.test(m.params.entry.url ?? '')) problems.push(m.params.entry.text);
};
await send('Runtime.enable');
await send('Page.enable');
await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true });
await send('Log.enable');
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
const svgFrame = (expr) => inFrame((f) => /\/plugin\/aic\.svg\/ui\//.test(f.url), expr);
const framePos = () => main(`(() => { const b = document.getElementById('view').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
const paperNow = () => svgFrame(`(() => { const p = document.getElementById('paper'); const b = p.getBoundingClientRect(); return { left: b.left, top: b.top, zoom: b.width / p.querySelector('svg').viewBox.baseVal.width }; })()`);
async function toPage(x, y) {
  const f = await framePos();
  const p = await paperNow();
  return { x: f.x + p.left + x * p.zoom, y: f.y + p.top + y * p.zoom };
}
const mouse = (type, p) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
async function clickAt(q) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, buttons: 0 }); await mouse('mousePressed', q); await mouse('mouseReleased', q); await sleep(100); }
async function dragPage(p, q) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, buttons: 0 });
  await mouse('mousePressed', p);
  for (let i = 1; i <= 8; i += 1) await mouse('mouseMoved', { x: p.x + ((q.x - p.x) * i) / 8, y: p.y + ((q.y - p.y) * i) / 8 });
  await mouse('mouseReleased', q);
  await sleep(150);
}
async function pluginPoint(selectorExpr, what) {
  const b = await waitFor(() => svgFrame(`(() => { const b = ${selectorExpr}; if (!b || b.disabled) return null; b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`), what);
  const f = await framePos();
  return { x: f.x + b.x, y: f.y + b.y };
}
// 아이콘 버튼은 글자가 없으므로 이름(aria-label)으로도 찾는다
const clickButton = async (label) => clickAt(await pluginPoint(`[...document.querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(label)} || x.getAttribute('aria-label') === ${JSON.stringify(label)})`, `${label} 버튼`));
async function typeInto(aria, text) {
  await clickAt(await pluginPoint(`document.querySelector('[aria-label=${JSON.stringify(aria)}]')`, `${aria} 칸`));
  await svgFrame(`(() => { const e = document.querySelector('[aria-label=${JSON.stringify(aria)}]'); e.select && e.select(); return true; })()`);
  await send('Input.insertText', { text });
}
const sideText = () => svgFrame(`document.getElementById('side').innerText`);
const drawnRev = () => main('drawnRev');
const waitDrawn = async (rev) => waitFor(async () => (await drawnRev()) === rev && (await main(`renderedRevs.has(${JSON.stringify(rev)})`)), `화면이 ${rev} 를 그림`, 15000);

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

await step('시작 화면에서 사람이 샘플을 고르면 실제 코어가 canvas.start 를 저장하고 화면이 그린다', async () => {
  await waitFor(() => svgFrame(`!document.getElementById('startView').hidden && document.querySelectorAll('.card').length === 3`), '시작 화면', 15000);
  await clickAt(await pluginPoint(`[...document.querySelectorAll('.card')].find((c) => c.querySelector('h3').textContent === 'Rocket icon').querySelector('button')`, '아이콘 시작 버튼'));
  await waitFor(async () => (await screen()).canvas !== null, '그림 시작', 10000);
  const c = (await screen()).canvas;
  assert.equal(c.reason, 'The person chose sample icon (Rocket icon) on the screen');
  await waitDrawn(await latest());
  assert.equal(await svgFrame(`document.querySelectorAll('#paper svg [id]').length`), 13);
  // 오른쪽 칸은 숨긴 채 시작한다(rawdev 2026-11-24). 뒤의 단계가 옆 칸의 글과 부품 목록을 보므로 버튼을 눌러 열어 둔다
  assert.equal(await svgFrame(`document.getElementById('side').hidden && document.getElementById('talkBar').hidden && document.getElementById('stageNote').hidden`), true, '오른쪽 칸, 보내는 칸, 도구 설명은 숨긴 채 시작한다');
  await clickButton('Parts and info');
  await waitFor(() => svgFrame(`!document.getElementById('side').hidden && document.querySelectorAll('.tree .row').length > 0`), '오른쪽 칸이 열림');
  await sleep(200);
});

const ids = {};
for (const [k, name] of Object.entries({ body: '몸통', flame: '불꽃', flameIn: '안쪽 불꽃', window: '창문' })) ids[k] = (await partNamed(name))?.id;
const aiBody = async () => (await reads.readConcept(ai, null, null, { forScreen: true })).body;
async function sayAndSend(said) {
  await typeInto('Message about this selection', said);
  await clickButton('Send to AI');
  return waitFor(async () => { const s = await currentSelection(); return s && s.said === said ? s : null; }, `코어에 보관된 선택(${said})`);
}

// 코어는 선택을 사람 화면과 같은 상태로 설명한다(032 3.4절, describeConceptSelection). 사람의 변경이 아직 공통 history 에 들지
// 않아 AI 의 상태에는 없어도, 사람이 방금 시작한 그림과 방금 옮긴 부품이 지금 그림으로 설명되어야 한다
await step('사람이 샘플을 고른 직후 부품을 가리켜 보내면, AI 가 아직 조작하지 않았어도 read_selection 이 지금 그림으로 설명한다', async () => {
  assert.equal((await aiBody()).canvas, null, 'AI 의 상태에는 아직 그림이 없다');
  await clickAt(await toPage(26, 30));
  await waitFor(async () => /Selected part[\s\S]*몸통 \(/.test(await sideText()), '몸통');
  const sel = await sayAndSend('이 몸통을 본다');
  assert.deepEqual(sel.records, [ids.body]);
  const text = await readSelection();
  assert.doesNotMatch(text, /There is no picture/);
  assert.match(text, /설명한 상태: 사람 화면과 같다/);
  assert.match(text, new RegExp(`Part pointed at: \\(${ids.body}\\) "몸통"`));
  assert.match(text, /이 몸통을 본다/);
  assert.equal((await aiBody()).canvas, null, '읽기만 했으므로 AI 의 상태는 그대로다');
});

await step('코어가 밝힌 기능: 선택, 고르기만 한 것, svg 와 png 출력을 받으므로 저장 버튼 둘이 보인다', async () => {
  const caps = await main('METHODS.capabilities()');
  assert.equal(caps.conceptSelection, true);
  assert.equal(caps.conceptPick, true);
  assert.deepEqual(caps.output, ['html', 'svg', 'png']);
  const save = await svgFrame(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent === 'Save as SVG file'); return { disabled: b.disabled }; })()`);
  assert.equal(save.disabled, false);
  const png = await svgFrame(`(() => { const g = document.querySelector('[aria-label="Save as PNG"]'); const s = document.querySelector('[aria-label="PNG size"]'); return { hidden: g.hidden, value: s.value, options: [...s.options].map((o) => o.textContent) }; })()`);
  assert.equal(png.hidden, false);
  assert.equal(png.value, 'size:512', '작은 아이콘은 처음에 긴 변 512 를 고른다');
  assert.deepEqual(png.options, ['64×64 (original size)', '128×128 (2×)', '256×256 (4×)', '512×512 (8×)', 'long side 256', 'long side 512', 'long side 1024']);
});

await step('부품 옮기기로 몸통을 끌면 실제 코어에 part.place 가 저장되고 그림에서 끈 만큼 옮겨진다', async () => {
  await clickButton('Move parts');
  const z = (await paperNow()).zoom;
  const b0 = (await partNamed('몸통')).box;
  const from = await toPage(26, 30);
  const rev0 = await latest();
  // 위로 옮겨 아래의 불꽃을 가리지 않게 한다
  await dragPage(from, { x: from.x + 50, y: from.y - 30 });
  await waitFor(async () => (await latest()) !== rev0, '옮김 저장');
  const p = await partNamed('몸통');
  assert.ok(Math.abs(p.box.x - b0.x - 50 / z) < 0.01 && Math.abs(p.box.y - b0.y + 30 / z) < 0.01, `옮긴 거리 ${p.box.x - b0.x}, ${p.box.y - b0.y}`);
  await waitDrawn(await latest());
  await clickButton('Select');
});

await step('부품을 옮긴 직후 가리켜 보내면 read_selection 이 옮긴 뒤의 위치로 설명한다', async () => {
  const p = await partNamed('몸통');
  const [dx, dy] = p.place.move;
  assert.ok(Math.abs(dx) > 1 && Math.abs(dy) > 1, `몸통이 옮겨져 있다(${dx}, ${dy})`);
  // 옮긴 몸통 위에 다른 부품(창문, 가운데 날개)이 그려진 곳을 피해, 몸통만 보이는 곳을 눌러 고른다
  const above = (await screen()).parts.filter((x) => x.kind === 'shape' && x.id !== ids.body && x.z > p.z && x.box);
  const covered = (x, y) => above.some((o) => x >= o.box.x - 1 && x <= o.box.x + o.box.w + 1 && y >= o.box.y - 1 && y <= o.box.y + o.box.h + 1);
  let picked = false;
  for (const fy of [0.8, 0.7, 0.6, 0.9, 0.5]) {
    for (const fx of [0.35, 0.65, 0.3, 0.7, 0.45, 0.55]) {
      const x = p.box.x + p.box.w * fx;
      const y = p.box.y + p.box.h * fy;
      if (picked || covered(x, y)) continue;
      await clickAt(await toPage(x, y));
      await sleep(200);
      picked = /Selected part[\s\S]*몸통 \(/.test(await sideText());
    }
  }
  assert.ok(picked, '옮긴 뒤의 위치에서 몸통을 골랐다');
  await sayAndSend('옮긴 몸통을 본다');
  const text = await readSelection();
  assert.match(text, /설명한 상태: 사람 화면과 같다/);
  assert.match(text, new RegExp(`Part pointed at: \\(${ids.body}\\) "몸통"`));
  const m = /placement move \(([-\d.]+), ([-\d.]+)\)/.exec(text);
  assert.ok(m, `옮김이 설명에 있다: ${text}`);
  assert.ok(Math.abs(Number(m[1]) - dx) < 0.01 && Math.abs(Number(m[2]) - dy) < 0.01, `옮긴 값 ${m[1]}, ${m[2]} 과 ${dx}, ${dy}`);
  assert.equal((await aiBody()).canvas, null, 'AI 는 아직 조작하지 않았다');
});

// 사람의 조작은 다른 참여자(AI)가 그 뒤를 기준으로 조작을 보낼 때 공통 history 에 합쳐진다(merge.ts 의 mergeUpTo)
await step('AI 가 위 조각에서 잡은 모양을 목표 모양 node 로 남기면 화면이 다시 그리고 이름표와 다르게 보인다', async () => {
  await aiApply([{ op: 'node.add', input: { name: '불꽃을 늘릴 곳', use: 'goal', piece: 'q.4.3' } }]);
  await waitDrawn(await latest());
  assert.deepEqual(await svgFrame(`[...document.querySelectorAll('#overlay .ov-node')].map((e) => e.getAttribute('class'))`), ['ov-node goal']);
  assert.match(await sideText(), /Nodes \(1\)[\s\S]*Target shape 불꽃을 늘릴 곳/);
  const common = (await reads.readConcept(ai, null, null, { forScreen: true })).body;
  assert.ok(common.canvas, '사람이 시작한 그림이 이제 AI 의 상태에도 있다');
});

await step('묶음 안 부품을 두 번 눌러 "이것만 빨갛게" 를 보내면 AI 가 read_selection 으로 그 부품과 감싼 묶음을 읽는다', async () => {
  await clickAt(await toPage(30.2, 48.5));
  await waitFor(async () => /Selected group[\s\S]*불꽃 \(/.test(await sideText()), '불꽃 묶음');
  await clickAt(await toPage(30.2, 48.5));
  await waitFor(async () => /Selected part[\s\S]*안쪽 불꽃 \(/.test(await sideText()), '안쪽 불꽃');
  await typeInto('Message about this selection', '이것만 빨갛게');
  await clickButton('Send to AI');
  const sel = await waitFor(currentSelection, '코어에 보관된 선택');
  assert.equal(sel.said, '이것만 빨갛게');
  assert.deepEqual(sel.records, [ids.flameIn, ids.flame]);
  assert.equal(sel.payload.format, 'aic.svg/selection-1');
  const text = await readSelection();
  assert.match(text, new RegExp(`Part pointed at: \\(${ids.flameIn}\\) "안쪽 불꽃" path`));
  assert.match(text, new RegExp(`Groups around it \\(nearest first\\): \\(${ids.flame}\\) "불꽃" group`));
  assert.match(text, /이것만 빨갛게/);
  // AI 가 그 부품만 고친다
  await aiApply([{ op: 'part.set', input: { part: ids.flameIn, fill: '#e53935' } }]);
  await waitDrawn(await latest());
  assert.equal(await svgFrame(`document.getElementById(${JSON.stringify(ids.flameIn)}).getAttribute('fill')`), '#e53935');
  assert.match(await sideText(), /Selected part[\s\S]*안쪽 불꽃 \(/, 'AI 가 고친 뒤에도 고른 것이 남는다');
});

await step('부품 목록에서 Shift 로 둘을 함께 골라 보내면 실제 코어가 보관하고 AI 가 read_selection 으로 둘 다 대상으로 읽는다', async () => {
  const row = async (id, modifiers = 0) => {
    const q = await pluginPoint(`document.querySelector('#side [data-part="${id}"]')`, `${id} 줄`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, buttons: 0 });
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: q.x, y: q.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, modifiers });
    await sleep(100);
  };
  await row(ids.window);
  await waitFor(async () => /Selected part[\s\S]*창문 \(/.test(await sideText()), '창문');
  await row(ids.flame, 8);
  await waitFor(async () => /2 parts selected together/.test(await sideText()), '창문과 불꽃 묶음');
  const sel = await sayAndSend('이 둘을 조금 위로');
  assert.equal(sel.payload.kind, 'parts');
  assert.deepEqual(sel.records, [ids.window, ids.flame]);
  const text = await readSelection();
  assert.match(text, /2 parts pointed at together/);
  assert.match(text, new RegExp(`- \\(${ids.window}\\) "창문" circle[\\s\\S]*- \\(${ids.flame}\\) "불꽃" group`));
  assert.match(text, /send operations to these 2 only/);
  assert.match(text, /이 둘을 조금 위로/);
  // AI 가 그 둘만 옮긴다. 고친 뒤에도 사람 화면의 고른 것은 남는다
  const w0 = await partNamed('창문');
  const f0 = await partNamed('불꽃');
  await aiApply([{ op: 'part.place', input: { part: ids.window, move: [w0.place.move[0], w0.place.move[1] - 2] } }, { op: 'part.place', input: { part: ids.flame, move: [f0.place.move[0], f0.place.move[1] - 2] } }]);
  await waitDrawn(await latest());
  assert.ok(Math.abs((await partNamed('창문')).box.y - w0.box.y + 2) < 0.01);
  assert.match(await sideText(), /2 parts selected together/);
});

await step('고르기만 하고 보내지 않아도 AI 가 read_selection 으로 읽는다. 보낸 선택은 그대로이고, 풀면 사라진다', async () => {
  const sentBefore = await currentSelection();
  const q = await pluginPoint(`document.querySelector('#side [data-part="${ids.body}"]')`, '몸통 줄');
  await clickAt(q);
  await waitFor(async () => /Selected part[\s\S]*몸통 \(/.test(await sideText()), '몸통을 고름');
  const text = await waitFor(async () => { const t = await readSelection(); return /화면에서 지금 고른 것\(보내지 않음\)/.test(t) ? t : null; }, 'AI 가 고르기만 한 것을 읽음');
  assert.match(text, new RegExp(`Part pointed at: \\(${ids.body}\\) "몸통"`));
  assert.match(text, /이 둘을 조금 위로/, '앞서 보낸 선택도 함께 읽힌다');
  assert.equal((await currentSelection()).id, sentBefore.id, '고르기만으로는 선택이 새로 보관되지 않는다');
  assert.match(await svgFrame(`document.getElementById('talkBar').innerText`), /AI reads this when you talk in the chat/);
  // Shift 로 더하면 고른 것도 여럿으로 바뀐다
  const w = await pluginPoint(`document.querySelector('#side [data-part="${ids.window}"]')`, '창문 줄');
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: w.x, y: w.y, buttons: 0 });
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: w.x, y: w.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, modifiers: 8 });
  await waitFor(async () => /2 parts pointed at together/.test(await readSelection()), 'AI 가 함께 고른 둘을 읽음');
  // 고른 것을 풀면(Esc) AI 에게도 보이지 않는다
  await svgFrame(`(() => { const s = document.getElementById('stage'); s.focus(); s.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()`);
  await waitFor(async () => !/화면에서 지금 고른 것\(보내지 않음\)/.test(await readSelection()), '고른 것이 지워짐');
});

await step('영역을 끌어 이름을 붙이면 이름표 node 가 저장되고 겹쳐 보기와 node 목록에 보인다', async () => {
  await dragPage(await toPage(4, 4), await toPage(20, 20));
  await waitFor(async () => /Selected area/.test(await sideText()), '고른 영역');
  await typeInto('Name to keep', '반짝이는 곳');
  await clickButton('Name and keep');
  await waitFor(async () => (await screen()).nodes.length === 2, 'node 저장');
  const n = (await screen()).nodes.find((x) => x.use === 'label');
  assert.equal(n.name, '반짝이는 곳');
  assert.equal(n.at.kind, 'region');
  await waitDrawn(await latest());
  assert.match(await sideText(), /Nodes \(2\)[\s\S]*Label 반짝이는 곳/);
  assert.deepEqual(await svgFrame(`[...document.querySelectorAll('#overlay .ov-name')].map((e) => e.textContent).filter((t) => t === '반짝이는 곳')`), ['반짝이는 곳']);
  // 조각 격자를 켜 둔 채 화면 사진을 남긴다
  await svgFrame(`(() => { const b = document.querySelector('#bar input[type=checkbox]'); if (!b.checked) b.click(); return true; })()`);
  assert.deepEqual((await svgFrame(`[...document.querySelectorAll('#overlay .ov-node')].map((e) => e.getAttribute('class'))`)).sort(), ['ov-node goal', 'ov-node label']);
});

await step('SVG 파일로 저장하면 실제 코어가 보관하고, 내려받은 파일이 보관한 것과 같으며 고친 색이 들어 있다', async () => {
  await clickButton('Save');
  await clickButton('Save as SVG file');
  await waitFor(() => fs.readdirSync(downloads).some((f) => f.endsWith('.svg') && fs.statSync(path.join(downloads, f)).size > 0), '내려받은 SVG 파일');
  await sleep(300);
  const file = path.join(downloads, fs.readdirSync(downloads).find((f) => f.endsWith('.svg')));
  const saved = fs.readFileSync(file, 'utf8');
  const outputs = await storage.transaction(doc, (tx) => tx.outputs());
  assert.equal(outputs.length, 1);
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${outputs[0].id}/file`, { headers: { authorization: `Bearer ${humanKey}` } });
  assert.match(res.headers.get('content-type') ?? '', /^image\/svg\+xml/);
  assert.equal(saved, await res.text(), '내려받은 바이트와 보관한 바이트가 같다');
  assert.match(saved, /^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/);
  assert.match(saved, /#e53935/);
  assert.doesNotMatch(saved, /<script/);
});

await step('PNG 로 저장하면 실제 코어가 SVG 를 그려 고른 크기의 PNG 를 보관하고, 내려받은 파일이 보관한 것과 같다', async () => {
  await clickButton('Save');
  await clickButton('Save as PNG');
  await waitFor(() => fs.readdirSync(downloads).some((f) => f.endsWith('.png') && fs.statSync(path.join(downloads, f)).size > 0), '내려받은 PNG 파일');
  await sleep(300);
  const name = fs.readdirSync(downloads).find((f) => f.endsWith('.png'));
  assert.match(name, /-512x512\.png$/, '파일 이름에 픽셀 크기가 붙는다');
  const saved = fs.readFileSync(path.join(downloads, name));
  assert.deepEqual([...saved.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'PNG 파일의 머리');
  assert.deepEqual([saved.readUInt32BE(16), saved.readUInt32BE(20)], [512, 512], '가장 긴 변 512 로 그렸다');
  assert.equal(saved[25], 6, '투명한 곳을 지키는 RGBA 다');
  const outputs = await storage.transaction(doc, (tx) => tx.outputs());
  assert.equal(outputs.length, 2);
  const png = outputs.find((o) => o.id !== undefined && /png/.test(JSON.stringify(o)));
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${png.id}/file`, { headers: { authorization: `Bearer ${humanKey}` } });
  assert.match(res.headers.get('content-type') ?? '', /^image\/png/);
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(saved), '내려받은 바이트와 보관한 바이트가 같다');
  assert.match(await svgFrame(`document.getElementById('toast').textContent`), /Saved: .*-512x512\.png \(512×512\)/);
});

if (shots) {
  fs.mkdirSync(shots, { recursive: true });
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, 'core-host.png'), Buffer.from(shot.data, 'base64'));
}

for (const r of results) console.log(r);
if (problems.length) { console.log(`브라우저 오류 ${problems.length}개:\n${problems.join('\n')}`); process.exitCode = 1; }
// 브라우저에게 스스로 끝내라고 먼저 말한다. Windows 에서는 kill 만으로 Edge 가 남아, 다음 실행이 같은 포트의 옛 브라우저에 붙어 단계가 어긋난다
await Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]);
ws.close();
browser.kill();
await server.close();
await storage.close();
await sleep(300);
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch {}
process.exit(process.exitCode ?? 0);
