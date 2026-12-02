// 실제 코어와 실제 호스트 화면으로 애니메이션 화면을 눌러 본다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-animation/check/core.check.mjs
// 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다. 포트는 AIC_PORT, 기본 4505).
// AI 의 조작과 read_selection 은 코어의 Engine 과 Generations 를 직접 부른다. 사람의 일은 모두 화면을 누르고 끌고 글자를 쳐서 한다.
// Edge 나 Chrome 이 필요하다(AIC_BROWSER). 화면 사진을 남기려면 AIC_SHOTS 에 폴더를 적는다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, pluginSnapshot, PluginRunner, Reads } from '../../core/src/index.ts';
import { startCoreServer } from '../../core/src/host/server.ts';
import { Generations } from '../../core/src/generation/generation.ts';
import { PICK_LABEL } from '../../core/src/concept/concept.ts';
import { buildModel, frameAt } from '../src/model.ts';
import '../src/load.ts';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.AIC_PORT ?? 4505);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-animation-core-'));
const downloads = path.join(tmp, 'downloads');
fs.mkdirSync(downloads);
const shots = process.env.AIC_SHOTS ?? null;

const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => p && fs.existsSync(p));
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
const made = await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: 'Animation check', plugin: 'aic.animation' });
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
const keyOf = async (id) => (await screen()).keys.find((k) => k.id === id);
const readSelection = async () => (await generations.readAnySelection(ai, null)).text;
const currentSelection = () => storage.transaction(doc, (tx) => tx.currentConceptSelection(HUMAN_ID));
/** 사람 화면과 같은 상태에서 논리가 계산한 t 초의 그림. */
const logicFrame = async (t) => frameAt(buildModel(await storage.transaction(doc, async (tx) => pluginSnapshot(await engine.history.view(tx, HUMAN_ID)))), t);
// 데이터 폴더 없이 켠 코어는 언어를 고르지 않았으면 한국어다. 아래 단계는 영어 화면을 보므로 영어로 켜고, 마지막 단계에서 한국어로 바꾼다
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
const frame = (expr) => inFrame((f) => /\/plugin\/aic\.animation\/ui\//.test(f.url), expr);
const framePos = () => main(`(() => { const b = document.getElementById('view').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
const mouse = (type, p, modifiers = 0) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, modifiers });
async function clickAt(q, modifiers = 0) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, buttons: 0 }); await mouse('mousePressed', q, modifiers); await mouse('mouseReleased', q, modifiers); await sleep(120); }
async function dragPage(p, q) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, buttons: 0 });
  await mouse('mousePressed', p);
  for (let i = 1; i <= 8; i += 1) await mouse('mouseMoved', { x: p.x + ((q.x - p.x) * i) / 8, y: p.y + ((q.y - p.y) * i) / 8 });
  await mouse('mouseReleased', q);
  await sleep(150);
}
/** 플러그인 화면 안의 요소의 가운데를 창의 위치로. at 은 요소 안에서의 가로 비율(0~1), v 는 세로 비율이다. */
async function pluginPoint(selectorExpr, what, at = 0.5, v = 0.5) {
  const b = await waitFor(() => frame(`(() => { const b = ${selectorExpr}; if (!b || b.disabled) return null; b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); return r.width > 0 ? { x: r.left + r.width * ${at}, y: r.top + r.height * ${v} } : null; })()`), what);
  const f = await framePos();
  return { x: f.x + b.x, y: f.y + b.y };
}
const RULER = '#tlRuler';
const buttonExpr = (label) => `[...document.querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(label)} || x.getAttribute('aria-label') === ${JSON.stringify(label)})`;
const clickButton = async (label) => clickAt(await pluginPoint(buttonExpr(label), `${label} 버튼`));
/** 시간 줄의 한 줄(눈금 줄이나 부품 줄, 속성 줄)에서 t 초의 위치. */
// 눈금 줄은 눈금이 있는 위쪽을 누른다(아래쪽에는 이름표가 있고, 이름표를 누르면 그 이름표가 골라진다)
const lanePoint = (rowSelector, t, duration, what) => pluginPoint(`document.querySelector(${JSON.stringify(`${rowSelector} .lane`)})`, what, t / duration, rowSelector === RULER ? 0.15 : 0.5);
const partRow = (part, prop = '') => `.trow[data-part="${part}"][data-prop="${prop}"]`;
/** 그림에 그려진 부품의 가운데(창의 위치). 재생 위치의 그림에서다. */
const partPoint = (id) => pluginPoint(`document.querySelector('#paper #${id}')`, `부품 ${id}`);
const attr = (id, name) => frame(`document.querySelector('#paper #${id}')?.getAttribute(${JSON.stringify(name)}) ?? null`);
const timeText = () => frame(`document.querySelector('#tbar .time').textContent`);
const talkText = () => frame(`document.getElementById('talkBar').hidden ? '' : document.getElementById('talkBar').textContent`);
const drawnRev = () => main('drawnRev');
const waitDrawn = async (rev) => waitFor(async () => (await drawnRev()) === rev && (await main(`renderedRevs.has(${JSON.stringify(rev)})`)), `화면이 ${rev} 를 그림`, 15000);
async function key(k, code) {
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
  await sleep(150);
}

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
const close = (a, b, eps, what) => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} 와 ${b} 가 다르다`);

await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });

await step('시작 화면에서 사람이 샘플을 고르면 실제 코어가 저장하고 화면이 그림과 시간 줄을 그린다', async () => {
  await waitFor(() => frame(`!document.getElementById('startView').hidden`), '시작 화면', 15000);
  await clickButton('Start with this sample');
  await waitFor(async () => (await screen()).canvas?.source?.sample === 'bounce', '샘플로 시작됨');
  await waitDrawn(await latest());
  const s = await screen();
  assert.deepEqual([s.parts.length, s.keys.length, s.marks.length, s.canvas.duration], [5, 16, 4, 1.2]);
  assert.deepEqual(await frame(`[...document.querySelectorAll('#paper [id]')].map((e) => e.id)`), ['pt1', 'pt2', 'pt3', 'pt4', 'pt5']);
  assert.deepEqual(await frame(`[...document.querySelectorAll('#tlRows .trow')].map((e) => e.getAttribute('data-part') + ':' + e.querySelectorAll('.kdot').length)`), ['pt3:5', 'pt4:3', 'pt2:3']);
  assert.equal(await timeText(), '0.00 / 1.20s');
});

await step('간단한 화면: 위쪽 줄은 얇은 아이콘 한 줄이고, 그림과 시간 줄이 화면을 쓰며, 오른쪽 칸은 숨겨져 있다', async () => {
  const box = await frame(`(() => { const r = (id) => { const e = document.getElementById(id); const b = e.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height), top: Math.round(b.top), bottom: Math.round(b.bottom), shown: !e.hidden && b.width > 0 }; }; return { bar: r('bar'), stage: r('stage'), timeline: r('timeline'), side: r('side'), talk: r('talkBar'), body: document.body.clientWidth, win: innerHeight }; })()`);
  assert.ok(box.bar.h <= 40, `위쪽 줄 높이 ${box.bar.h}`);
  assert.equal(box.side.shown, false, '오른쪽 칸은 숨겨져 있다');
  assert.equal(box.talk.shown, false, '보내는 칸은 고른 것이 있을 때만 뜬다');
  assert.ok(box.stage.w >= box.body - 20, `그림 칸이 화면 폭을 쓴다: ${box.stage.w} / ${box.body}`);
  assert.ok(box.timeline.shown && box.timeline.top >= box.stage.bottom, '시간 줄이 그림 아래에 보인다');
  assert.ok(box.stage.h >= box.win * 0.5, `그림 칸이 화면 높이의 절반 이상이다: ${box.stage.h} / ${box.win}`);
  const icons = await frame(`[...document.querySelectorAll('#bar button.icon, #tbar button.icon')].map((b) => ({ label: b.getAttribute('aria-label'), title: b.getAttribute('title'), w: Math.round(b.getBoundingClientRect().width) }))`);
  assert.ok(icons.length >= 14 && icons.every((b) => b.label && b.title && b.w <= 30), JSON.stringify(icons));
});

await step('재생하면 그림이 움직이고 재생 위치가 가며, 멈추면 그 순간이 "고르기만 한 것" 으로 AI 에게 읽힌다', async () => {
  const before = await attr('pt3', 'transform');
  await clickButton('Play');
  await waitFor(async () => (await attr('pt3', 'transform')) !== before && (await timeText()) !== '0.00 / 1.20s', '그림이 움직임');
  const a = await timeText();
  await sleep(300);
  assert.notEqual(await timeText(), a, '재생 위치가 계속 간다');
  await clickButton('Pause');
  const stopped = await timeText();
  await sleep(250);
  assert.equal(await timeText(), stopped, '멈추면 재생 위치가 그대로다');
  const at = Number(stopped.split(' ')[0]);
  const text = await waitFor(async () => { const t = await readSelection(); return t.includes(PICK_LABEL) && /The paused moment the person was looking at/.test(t) ? t : null; }, '멈춘 순간이 읽힘');
  const read = Number(/The paused moment the person was looking at: ([\d.]+)s/.exec(text)[1]);
  close(read, at, 0.011, '화면의 재생 위치와 AI 가 읽은 순간');
  assert.match(text, new RegExp(`Selected time: the moment ${String(read).replace('.', '\\.')}s`));
  assert.equal((await currentSelection()) ?? null, null, '고르기만으로는 선택이 보관되지 않는다');
});

await step('눈금 줄을 누르면 그 순간으로 가고, 그 순간의 그림은 논리가 계산한 것과 같다', async () => {
  await clickAt(await lanePoint(RULER, 0.6, 1.2, '눈금 줄의 0.6초'));
  await waitFor(async () => (await timeText()) === '0.60 / 1.20s', '0.6초로 감');
  assert.equal(await attr('pt3', 'transform'), 'matrix(1 0 0 1 0 -60)');
  assert.equal(await attr('pt4', 'fill'), '#ff7043');
  assert.equal(await attr('pt2', 'opacity'), '0.15');
  // 브라우저가 실제로 그린 공 몸통의 위치를 그림 단위로 되돌려 논리의 영역과 견준다
  for (const [t, label] of [[0.6, '0.6초'], [0.3, '0.3초'], [0, '0초']]) {
    await clickAt(await lanePoint(RULER, t, 1.2, `눈금 줄의 ${label}`));
    await waitFor(async () => (await timeText()) === `${t.toFixed(2)} / 1.20s`, `${label}로 감`);
    const want = (await logicFrame(t)).get('pt4').box;
    const got = await frame(`(() => { const p = document.getElementById('paper').getBoundingClientRect(); const z = p.width / 160; const b = document.querySelector('#paper #pt4').getBoundingClientRect(); return { x: (b.left - p.left) / z, y: (b.top - p.top) / z, w: b.width / z, h: b.height / z }; })()`);
    for (const k of ['x', 'y', 'w', 'h']) close(got[k], want[k], 0.2, `${label} 공 몸통의 ${k}`);
  }
  await clickAt(await lanePoint(RULER, 0.6, 1.2, '눈금 줄의 0.6초'));
  await waitFor(async () => /the moment at 0\.6s/.test(await talkText()), '보내는 칸에 고른 순간이 보임');
  // 보내는 칸은 그림 칸의 위쪽에 뜨고(rawdev "상단에 둬"), 화면에 맞춘 그림을 가리지 않는다
  const place = await frame(`(() => { const b = (id) => document.getElementById(id).getBoundingClientRect(); return { stage: b('stage').top, talk: b('talkBar').top, talkBottom: b('talkBar').bottom, paper: b('paper').top }; })()`);
  assert.ok(place.talk - place.stage <= 12, `보내는 칸이 그림 칸의 맨 위에 있다 (${JSON.stringify(place)})`);
  assert.ok(place.paper >= place.talkBottom, `화면에 맞춘 그림이 보내는 칸 아래에서 시작한다 (${JSON.stringify(place)})`);
  const text = await waitFor(async () => { const t = await readSelection(); return /Selected time: the moment 0\.6s/.test(t) ? t : null; }, '고른 순간이 읽힘');
  assert.match(text, /No part or keyframe was selected\. The person is talking about the whole picture at that time/);
});

await step('그림에서 부품을 누르면 맨 바깥 묶음이, 같은 곳을 다시 누르면 안쪽 도형이 골라지고, 고른 시간은 그대로다', async () => {
  const p = await partPoint('pt4');
  await clickAt(p);
  await waitFor(async () => /공 \(pt3\), the moment at 0\.6s/.test(await talkText()), '공 묶음을 고름').catch(async (e) => { throw new Error(`${e.message}. 보내는 칸: ${await talkText()} / 누른 곳: ${JSON.stringify(p)} / 그곳의 요소: ${await main(`(() => { const e = document.elementFromPoint(${p.x}, ${p.y}); return e ? e.tagName + '#' + e.id : null; })()`)} / 화면 안: ${await frame(`(() => { const f = ${JSON.stringify(await framePos())}; const e = document.elementFromPoint(${p.x} - f.x, ${p.y} - f.y); return e ? e.tagName + '#' + e.id + '.' + e.className : null; })()`)}`); });
  let text = await waitFor(async () => { const t = await readSelection(); return /\(pt3\) "공" group\. No property was selected/.test(t) ? t : null; }, '공 묶음이 읽힘');
  assert.match(text, /- move: \(0, -60\) at this moment \(keyframe kf2\)/);
  await clickAt(p);
  await waitFor(async () => /공 몸통 \(pt4\), the moment at 0\.6s/.test(await talkText()), '안쪽 공 몸통을 고름');
  text = await waitFor(async () => { const t = await readSelection(); return /\(pt4\) "공 몸통" circle, groups around it/.test(t) ? t : null; }, '공 몸통이 읽힘');
  assert.match(text, /- fill: #ff7043 at this moment \(keyframe kf15\)/);
  // 고른 부품의 줄이 시간 줄에 나오고, 움직임이 지나는 곳이 그림 위에 보인다
  assert.equal(await frame(`document.querySelector('.trow[data-part="pt4"]').classList.contains('on')`), true);
  assert.equal(await frame(`document.querySelectorAll('#overlay .ov-path').length`), 1);
});

await step('세밀한 선택: 속성 줄 위를 끌어 "이 부품의 0.3초에서 0.9초 사이의 옮김" 을 고르고 보내면 AI 가 같은 것을 읽는다', async () => {
  await clickAt(await pluginPoint(`document.querySelector('${partRow('pt3')} .toggle')`, '공의 속성 줄 펼치기'));
  await waitFor(() => frame(`!!document.querySelector('${partRow('pt3', 'move')}')`), '옮김 줄');
  await dragPage(await lanePoint(partRow('pt3', 'move'), 0.3, 1.2, '옮김 줄의 0.3초'), await lanePoint(partRow('pt3', 'move'), 0.9, 1.2, '옮김 줄의 0.9초'));
  await waitFor(async () => /position of 공 \(pt3\), 0\.3s~0\.9s/.test(await talkText()), '옮김의 구간을 고름');
  assert.equal(await timeText(), '0.30 / 1.20s', '구간의 처음으로 간다');
  // 고른 줄에만 구간의 띠가 보인다
  assert.deepEqual(await frame(`[...document.querySelectorAll('#tlRows .trow')].filter((r) => r.querySelector('.band')).map((r) => r.getAttribute('data-part') + '.' + r.getAttribute('data-prop'))`), ['pt3.move']);
  // 보내기 전에도 고르기만 한 것으로 읽힌다
  await waitFor(async () => ((t) => t.includes(PICK_LABEL) && /Selected properties: move/.test(t))(await readSelection()), '보내기 전의 고른 것');
  await clickAt(await pluginPoint(`document.querySelector('#talkBar input[type=text]')`, '할 말 칸'));
  await send('Input.insertText', { text: '이 구간에서 더 높이 튀게' });
  await clickButton('Send to AI');
  const sel = await waitFor(async () => { const s = await currentSelection(); return s && s.said === '이 구간에서 더 높이 튀게' ? s : null; }, '코어에 보관된 선택');
  assert.deepEqual(sel.records, ['pt3', 'kf2']);
  assert.deepEqual(sel.payload.targets, [{ part: 'pt3', props: ['move'] }]);
  assert.deepEqual(sel.payload.time, { from: 0.3, to: 0.9 });
  assert.deepEqual([sel.payload.at, sel.payload.playing], [0.3, false]);
  const text = await readSelection();
  assert.match(text, /이 구간에서 더 높이 튀게/);
  assert.match(text, /The paused moment the person was looking at: 0\.3s\./);
  assert.match(text, /Selected time: from 0\.3s to 0\.9s \(0\.6s long\)/);
  assert.match(text, /- \(pt3\) "공" group\. Selected properties: move\n {2}- move: \(0, -41\.\d+\) at 0\.3s, \(0, -41\.\d+\) at 0\.9s\. Keyframes in the range: \(kf2\) 0\.6s \(0, -60\) \[ease-in\]\. Just before: \(kf1\) 0s \(0, 0\) \[ease-out\]\. Just after: \(kf3\) 1\.2s \(0, 0\) \[linear\]/);
  assert.doesNotMatch(text, /- scale:/, '고르지 않은 속성은 적지 않는다');
  assert.match(await talkText(), /sent \(sel\d+\)/);
});

await step('AI 가 그 구간의 키프레임만 고치면 사람 화면의 그림과 시간 줄이 바뀐다', async () => {
  await aiApply([{ op: 'key.update', input: { key: 'kf2', value: [0, -80] } }, { op: 'mark.add', input: { name: '더 높이', at: 0.6 } }]);
  await waitDrawn(await latest());
  await clickAt(await lanePoint(RULER, 0.6, 1.2, '눈금 줄의 0.6초'));
  await waitFor(async () => (await attr('pt3', 'transform')) === 'matrix(1 0 0 1 0 -80)', '공이 80 올라감');
  assert.ok((await frame(`[...document.querySelectorAll('#tlRuler .mk')].map((e) => e.textContent)`)).includes('더 높이'));
});

await step('키프레임을 눌러 고르면 AI 가 그 키프레임으로 읽고, 끌면 그 시각이 바뀌어 저장된다', async () => {
  const dot = `document.querySelector('${partRow('pt3', 'move')} .kdot[data-keys="kf2"]')`;
  await clickAt(await pluginPoint(dot, '키프레임 kf2'));
  await waitFor(async () => /keyframe kf2 \(공 position 0\.6s\)/.test(await talkText()), '키프레임을 고름');
  const text = await waitFor(async () => { const t = await readSelection(); return t.includes(PICK_LABEL) && /1 selected keyframes/.test(t) ? t : null; }, '고른 키프레임이 읽힘');
  assert.match(text, /- \(kf2\) move of \(pt3\) "공" group, 0\.6s, value \(0, -80\), ease-in until the next keyframe/);
  await dragPage(await pluginPoint(dot, '키프레임 kf2'), await lanePoint(partRow('pt3', 'move'), 0.75, 1.2, '옮김 줄의 0.75초'));
  await waitFor(async () => (await keyOf('kf2')).t === 0.75, 'kf2 의 시각이 0.75초로 저장됨');
  await waitDrawn(await latest());
  assert.equal(await frame(`document.querySelector('${partRow('pt3', 'move')} .kdot[data-keys="kf2"]').style.left`), '62.5%');
});

await step('부품 옮기기: 옮김에 키프레임이 있는 부품을 끌면 지금 순간의 키프레임이 생긴다', async () => {
  await clickAt(await lanePoint(RULER, 0.3, 1.2, '눈금 줄의 0.3초'));
  await waitFor(async () => (await timeText()) === '0.30 / 1.20s', '0.3초로 감');
  const before = (await screen()).keys.length;
  const zoom = await frame(`document.getElementById('paper').getBoundingClientRect().width / 160`);
  await clickButton('Move parts');
  const p = await partPoint('pt4');
  await dragPage(p, { x: p.x + 20 * zoom, y: p.y });
  await waitFor(async () => (await screen()).keys.length === before + 1, '새 키프레임');
  await waitDrawn(await latest());
  const made = (await screen()).keys.find((k) => k.part === 'pt3' && k.prop === 'move' && k.t === 0.3);
  assert.ok(made, '공의 옮김에 0.3초 키프레임이 생겼다');
  close(made.value[0], 20, 0.6, '가로로 끈 거리');
  await clickButton('Select');
});

await step('점 도구로 빈 곳을 가리키면 "그 순간의 여기" 로 읽힌다', async () => {
  await clickButton('Point');
  const f = await framePos();
  const spot = await frame(`(() => { const p = document.getElementById('paper').getBoundingClientRect(); const z = p.width / 160; return { x: p.left + 130 * z, y: p.top + 30 * z }; })()`);
  await clickAt({ x: f.x + spot.x, y: f.y + spot.y });
  const said = await waitFor(async () => /point \(([\d.]+), ([\d.]+)\)/.exec(await talkText()), `점을 가리킴(보내는 칸: ${await talkText()})`);
  close(Number(said[1]), 130, 0.5, '가리킨 점의 x');
  close(Number(said[2]), 30, 0.5, '가리킨 점의 y');
  const text = await waitFor(async () => { const t = await readSelection(); return /Pointed spot: \([\d.]+, [\d.]+\), in the picture at 0\.3s/.test(t) ? t : null; }, '가리킨 점이 읽힘');
  const read = /Pointed spot: \(([\d.]+), ([\d.]+)\)/.exec(text);
  close(Number(read[1]), 130, 0.5, 'AI 가 읽은 점의 x');
  close(Number(read[2]), 30, 0.5, 'AI 가 읽은 점의 y');
  assert.match(text, /Nothing is drawn at that spot at that moment \(empty space\)/);
  await clickButton('Select');
  await key('Escape', 27);
  await waitFor(async () => (await talkText()) === '', '고른 것을 풂');
  await waitFor(async () => !/Pointed spot/.test(await readSelection()), '고른 것을 풀면 사라짐');
});

let savedSvg = null;
await step('움직이는 SVG 로 저장하면 실제 코어가 보관하고, 내려받은 파일이 보관한 것과 같다', async () => {
  // AI 가 사람의 변경을 합쳐 두 쪽의 상태를 같게 한다
  await aiApply([]);
  await waitDrawn(await latest());
  const caps = await main('METHODS.capabilities()');
  assert.equal(caps.conceptSelection, true);
  assert.deepEqual([...caps.output].sort(), ['html', 'png', 'svg']);
  await clickButton('Save');
  await clickButton('Save as moving SVG');
  await waitFor(() => fs.readdirSync(downloads).some((f) => f.endsWith('.svg') && fs.statSync(path.join(downloads, f)).size > 0), '내려받은 SVG 파일');
  await sleep(300);
  savedSvg = path.join(downloads, fs.readdirSync(downloads).find((f) => f.endsWith('.svg')));
  const saved = fs.readFileSync(savedSvg, 'utf8');
  const outputs = await storage.transaction(doc, (tx) => tx.outputs());
  assert.equal(outputs.length, 1);
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${outputs[0].id}/file`, { headers: { authorization: `Bearer ${humanKey}` } });
  assert.match(res.headers.get('content-type') ?? '', /^image\/svg\+xml/);
  assert.equal(saved, await res.text(), '내려받은 바이트와 보관한 바이트가 같다');
  assert.match(saved, /^<svg[\s>][\s\S]*@keyframes pt3-move[\s\S]*#pt3-move \{ animation: pt3-move 1\.2s linear infinite both; \}/);
  assert.doesNotMatch(saved, /<script/);
  if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, 'animation.svg'), saved); }
});

await step('저장한 SVG 를 브라우저에서 열면 여러 순간의 그림이 논리가 계산한 것(화면의 재생)과 같다', async () => {
  assert.ok(savedSvg, '앞 단계에서 저장한 파일이 있어야 한다');
  const { targetId } = await send('Target.createTarget', { url: pathToFileURL(savedSvg).href });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const evalIn = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  await waitFor(() => evalIn(`document.documentElement && document.documentElement.localName === 'svg' && document.getAnimations().length > 0`), '저장한 SVG 의 움직임이 시작됨');
  assert.equal(await evalIn(`document.getAnimations().length`), 5, '공의 옮김과 크기, 그림자의 크기와 불투명도, 공 몸통의 색');
  for (const t of [0, 0.1, 0.3, 0.45, 0.75, 0.9, 1.15, 1.2]) {
    // 모든 움직임을 멈추고 같은 순간으로 옮긴 뒤 브라우저가 계산한 행렬과 색을 읽는다. 끝(1.2초)은 되풀이의 처음이 되므로 바로 앞을 본다
    const at = Math.min(t, 1.2 - 1e-6);
    const got = await evalIn(`(() => { for (const a of document.getAnimations()) { a.pause(); a.currentTime = ${at * 1000}; } const m = (id) => { const c = document.getElementById(id).getCTM(); return [c.a, c.b, c.c, c.d, c.e, c.f]; }; const cs = (id) => getComputedStyle(document.getElementById(id)); return { pt4: m('pt4'), pt5: m('pt5'), pt2: m('pt2'), fill: cs('pt4').fill, opacity: Number(cs('pt2').opacity) }; })()`);
    const want = await logicFrame(at);
    for (const id of ['pt4', 'pt5', 'pt2']) want.get(id).world.forEach((v, i) => close(got[id][i], v, 0.02, `${t}초 ${id} 의 행렬 ${i}`));
    const rgb = /rgb\((\d+), (\d+), (\d+)\)/.exec(got.fill).slice(1).map(Number);
    const hex = want.get('pt4').st.fill;
    [1, 3, 5].forEach((k, i) => close(rgb[i], parseInt(hex.slice(k, k + 2), 16), 1.5, `${t}초 공 몸통의 색 ${i}`));
    close(got.opacity, want.get('pt2').st.opacity, 0.005, `${t}초 그림자의 불투명도`);
  }
  await send('Target.closeTarget', { targetId });
});

await step('HTML 로 저장하면 같은 움직임이 든 HTML 파일이 내려온다', async () => {
  await clickButton('Save');
  await clickButton('Save as HTML');
  await waitFor(() => fs.readdirSync(downloads).some((f) => f.endsWith('.html') && fs.statSync(path.join(downloads, f)).size > 0), '내려받은 HTML 파일');
  await sleep(300);
  const saved = fs.readFileSync(path.join(downloads, fs.readdirSync(downloads).find((f) => f.endsWith('.html'))), 'utf8');
  assert.match(saved, /^<!doctype html>[\s\S]*<title>튀는 공<\/title>[\s\S]*@keyframes pt3-move[\s\S]*classList\.toggle\('paused'\)/);
  if (shots) fs.writeFileSync(path.join(shots, 'animation.html'), saved);
});

await step('PNG 로 저장하면 코어가 첫 순간의 그림을 PNG 파일로 내려 준다', async () => {
  await clickButton('Save');
  await clickButton('Save first moment as PNG');
  await waitFor(() => fs.readdirSync(downloads).some((f) => f.endsWith('.png') && fs.statSync(path.join(downloads, f)).size > 0), '내려받은 PNG 파일', 20000);
  await sleep(300);
  const png = fs.readFileSync(path.join(downloads, fs.readdirSync(downloads).find((f) => f.endsWith('.png'))));
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG 파일의 머리');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [512, 384]);
  if (shots) fs.writeFileSync(path.join(shots, 'animation.png'), png);
});

if (shots) {
  fs.mkdirSync(shots, { recursive: true });
  try {
    await clickAt(await lanePoint(RULER, 0.45, 1.2, '눈금 줄의 0.45초'));
    await dragPage(await lanePoint(partRow('pt3', 'move'), 0.4, 1.2, '옮김 줄'), await lanePoint(partRow('pt3', 'move'), 0.95, 1.2, '옮김 줄'));
    await clickButton('Selection and lists');
  } catch { /* 앞 단계가 실패했으면 고르지 않고 찍는다 */ }
  await sleep(400);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, 'animation-host.png'), Buffer.from(shot.data, 'base64'));
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await sleep(400);
  const dark = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, 'animation-host-dark.png'), Buffer.from(dark.data, 'base64'));
  await send('Emulation.setEmulatedMedia', { features: [] });
}

await step('사람이 AIC 화면의 언어를 한국어로 바꾸면 다시 연 플러그인 화면의 글이 한국어이고, 보낸 선택 내용은 영어 그대로다', async () => {
  const res = await fetch(`${server.url}/api/settings/language`, { method: 'POST', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ language: 'ko' }) });
  assert.equal(res.status, 200);
  // 호스트는 언어가 바뀌면 화면을 다시 연다. 여기서는 기다리지 않고 직접 다시 연다
  await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });
  await waitFor(() => frame(`document.documentElement.lang === 'ko' && !!document.querySelector('#paper #pt4')`), '한국어로 다시 연 플러그인 화면', 15000);
  assert.equal(await frame(`document.querySelector('#tbar .time').textContent`), '0.00 / 1.20초');
  assert.deepEqual(await frame(`[...document.querySelectorAll('#bar button.icon')].slice(0, 4).map((b) => b.getAttribute('aria-label'))`), ['고르기', '가리키기', '부품 옮기기', '화면 이동']);
  assert.equal(await frame(`document.getElementById('stage').getAttribute('aria-label')`), '그림');
  await clickAt(await partPoint('pt4'));
  await waitFor(async () => /^고른 것: 공 \(pt3\)/.test(await talkText()), '보내는 칸이 한국어로 뜸');
  assert.equal(await frame(`document.querySelector('#talkBar .btn.primary').textContent`), 'AI 에게 보내기');
  await clickButton('AI 에게 보내기');
  const sel = await waitFor(async () => { const s = await currentSelection(); return s && s.said !== '이 구간에서 더 높이 튀게' && s.payload.labels?.pt3 === '공 group' ? s : null; }, '한국어 화면이 보낸 선택');
  assert.deepEqual(sel.payload.targets, [{ part: 'pt3' }]);
  await waitFor(async () => /보냄\(sel\d+\)/.test(await talkText()), '보낸 표시가 한국어로 보임');
  if (shots) {
    await sleep(300);
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, 'animation-host-ko.png'), Buffer.from(shot.data, 'base64'));
  }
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
