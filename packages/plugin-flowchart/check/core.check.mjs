// 실제 코어와 실제 호스트 화면으로 순서도 화면을 눌러 본다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-flowchart/check/core.check.mjs
// 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다. 포트는 AIC_PORT, 기본 4631. 브라우저는 그다음 번호).
// AI 의 조작과 read_selection 은 코어의 Engine 과 Generations 를 직접 부른다. 사람의 일은 모두 화면을 누르고 글자를 쳐서 한다.
// Edge 나 Chrome 이 필요하다(AIC_BROWSER). 화면 사진을 남기려면 AIC_SHOTS 에 폴더를 적는다. 브라우저 프로필과 내려받은 파일은
// AIC_CHECK_TMP(없으면 운영체제의 임시 폴더) 아래의 새 폴더에 두고 끝나면 지운다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, PluginRunner, Reads } from '../../core/src/index.ts';
import { startCoreServer } from '../../core/src/host/server.ts';
import { Generations } from '../../core/src/generation/generation.ts';
import '../src/load.ts';

/** 브라우저가 찍은 PNG(8비트 RGB 나 RGBA, 줄 엇갈림 없음)의 픽셀. 화면의 한 부분을 견줄 때 쓴다(마인드맵의 check 와 같다). */
function screenPixels(png) {
  let at = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const parts = [];
  while (at < png.length) {
    const len = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      channels = body[9] === 2 ? 3 : body[9] === 6 ? 4 : 0;
      if (body[8] !== 8 || !channels || body[12] !== 0) throw new Error(`읽지 못하는 PNG 다(bit ${body[8]}, color ${body[9]}, interlace ${body[12]})`);
    } else if (type === 'IDAT') parts.push(body);
    at += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(parts));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x += 1) {
      const a = x >= channels ? pixels[y * stride + x - channels] : 0;
      const b = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? pixels[(y - 1) * stride + x - channels] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      pixels[y * stride + x] = (line[x] + add) & 255;
    }
  }
  return { width, height, channels, pixels };
}

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.AIC_PORT ?? 4631);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(process.env.AIC_CHECK_TMP ?? os.tmpdir(), 'aic-flowchart-core-'));
const downloads = path.join(tmp, 'downloads');
fs.mkdirSync(downloads);
const shots = process.env.AIC_SHOTS ?? null;

const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find((p) => fs.existsSync(p));
if (!browserPath) { console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다'); process.exit(2); }

// ---- 코어 ----
const runner = await PluginRunner.create();
const plugin = runner.load(pluginDir);
// 링크의 대상을 둘 다른 화면으로 마인드맵도 싣는다. 대상이 다른 순서도면 화면의 frame 을 순서도 주소로 찾을 때 둘이 섞일 수 있다
const mindmap = runner.load(path.join(pluginDir, '../plugin-mindmap'));
const plugins = new Map([[plugin.manifest.id, plugin], [mindmap.manifest.id, mindmap]]);
const storage = await openStorage('sqlite::memory:');
const auth = new Auth(storage);
await auth.ensureDefaults();
const humanKey = await auth.issue(HUMAN_ID);
const engine = new Engine(storage, runner, plugins);
const reads = new Reads(engine);
const generations = new Generations(engine, reads);
const made = await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: '순서도 확인', plugin: 'aic.flowchart' });
const doc = made.documentId;
const ai = { documentId: doc, participant: AI_ID, tool: { name: 'check' } };
let reqNo = 0;
const latest = () => storage.transaction(doc, async (tx) => (await tx.latestRevision()));
async function aiApply(steps, instance) {
  const r = await engine.apply(ai, { requestId: `ai-${(reqNo += 1)}`, base: await latest(), steps, ...(instance ? { instance } : {}) });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}
// 사람이 화면에서 한 조작은 아직 공통 history 에 들지 않았을 수 있다. 다른 참여자의 변경까지 얹은 상태를 읽는다
const screen = async () => { const r = await reads.readConcept(ai, null, null, { forScreen: true }); return r.withOthers ?? r.body; };
const readSelection = async () => (await generations.readAnySelection(ai, null)).text;
const currentSelection = () => storage.transaction(doc, (tx) => tx.currentConceptSelection(HUMAN_ID));
// 데이터 폴더 없이 켠 코어는 언어를 고른 적이 없으면 한국어로 답한다. 영어 글을 기대하는 단계들이 흔들리지 않게 영어로 고정한다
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
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon/.test(m.params.entry.url ?? '')) problems.push(`${m.params.entry.text} ${m.params.entry.url ?? ''}`);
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
const fcFrame = (expr) => inFrame((f) => /\/plugin\/aic\.flowchart\/ui\//.test(f.url), expr);
const framePos = () => main(`(() => { const b = document.getElementById('view').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
const mouse = (type, p) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
async function clickAt(q) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, buttons: 0 }); await mouse('mousePressed', q); await mouse('mouseReleased', q); await sleep(100); }
async function pluginPoint(selectorExpr, what) {
  // 옆 칸의 목록처럼 넘겨 보는 칸 안에 있으면 보이게 넘긴 뒤 잰다
  const b = await waitFor(() => fcFrame(`(() => { const b = ${selectorExpr}; if (!b || b.disabled) return null; if (b.closest && b.closest('#panel')) b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); if (!r.width) return null; return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`), what);
  const f = await framePos();
  return { x: f.x + b.x, y: f.y + b.y };
}
const clickButton = async (label) => clickAt(await pluginPoint(`[...document.querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(label)} || x.getAttribute('aria-label') === ${JSON.stringify(label)})`, `${label} 버튼`));
const drawnRev = () => main('drawnRev');
const waitDrawn = async (rev) => waitFor(async () => (await drawnRev()) === rev && (await main(`renderedRevs.has(${JSON.stringify(rev)})`)), `화면이 ${rev} 를 그림`, 15000);
const KEYS = { Enter: 13, Escape: 27 };
async function key(k) {
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: KEYS[k], nativeVirtualKeyCode: KEYS[k] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: KEYS[k], nativeVirtualKeyCode: KEYS[k] });
  await sleep(150);
}
async function photo(name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await sleep(250);
  const s = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, name), Buffer.from(s.data, 'base64'));
}
/** 노드의 상자(path.box) 가운데. 글자가 아니라 상자를 누른다. */
const nodePoint = (id) => pluginPoint(`document.querySelector('[data-node="${id}"] .box')`, `노드 ${id}`);
const drawn = (attr) => fcFrame(`[...document.querySelectorAll('[${attr}]')].map((e) => e.getAttribute('${attr}'))`);
/**
 * 실제로 그린 모양을 잰다. 상자끼리 겹치는지, 글자가 상자 밖으로 나가는지, 화살표가 두 끝이 아닌 상자를 지나는지(선 위의 점들로 본다),
 * 모든 상자가 그림 칸 안에 보이는지.
 */
const geometry = () => fcFrame(`(() => {
  const canvas = document.getElementById('canvas').getBoundingClientRect();
  const boxes = [...document.querySelectorAll('[data-node]')].map((g) => ({ id: g.getAttribute('data-node'), r: g.querySelector('.box').getBoundingClientRect(), t: g.querySelector('.label')?.getBoundingClientRect() ?? null }));
  const overlap = [];
  boxes.forEach((a, i) => boxes.forEach((b, j) => { if (i < j && a.r.left < b.r.right - 0.5 && b.r.left < a.r.right - 0.5 && a.r.top < b.r.bottom - 0.5 && b.r.top < a.r.bottom - 0.5) overlap.push(a.id + '/' + b.id); }));
  const spill = boxes.filter((b) => b.t && (b.t.left < b.r.left - 1 || b.t.right > b.r.right + 1 || b.t.top < b.r.top - 1 || b.t.bottom > b.r.bottom + 1)).map((b) => b.id);
  const inside = boxes.every((b) => b.r.left >= canvas.left - 0.5 && b.r.right <= canvas.right + 0.5 && b.r.top >= canvas.top - 0.5 && b.r.bottom <= canvas.bottom + 0.5);
  const world = document.getElementById('world');
  const m = world.getScreenCTM();
  const through = [];
  for (const g of document.querySelectorAll('[data-edge]')) {
    const id = g.getAttribute('data-edge');
    const line = g.querySelector('.edge-line');
    const ends = [g.getAttribute('data-from'), g.getAttribute('data-to')];
    const total = line.getTotalLength();
    for (let s = 0; s <= total; s += 3) {
      const p = line.getPointAtLength(s).matrixTransform(m);
      for (const b of boxes) {
        if (b.id === ends[0] || b.id === ends[1]) continue;
        if (p.x > b.r.left + 2 && p.x < b.r.right - 2 && p.y > b.r.top + 2 && p.y < b.r.bottom - 2) { through.push(id + ' ' + b.id); break; }
      }
    }
  }
  return { boxes: boxes.length, overlap, spill, inside, through: [...new Set(through)] };
})()`);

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

const FLOW = [
  '---',
  'title: Password reset',
  '---',
  'flowchart TB',
  '  start([Start]) --> ask[/Enter your email address/]',
  '  ask --> found{Does an account exist for this email?}',
  '  found -->|yes| send[Send a reset link]',
  '  found -->|no| fail[Show an error]',
  '  fail -.->|try again| ask',
  '  send --> wait[(Token store)]',
  '  wait --> done([Done])',
  '  start -->|already signed in| done',
].join('\n');
let ids = {};

await step('빈 순서도에 한 줄 안내가 보이고, AI 가 flow.mermaid 로 판단과 되돌아가는 화살표가 있는 순서도를 넣으면 화면이 그린다', async () => {
  await waitFor(() => fcFrame(`!document.getElementById('empty').hidden && document.getElementById('empty').textContent === 'Ask the AI to draw a flowchart'`), '빈 화면 안내', 15000);
  const r = await aiApply([{ op: 'flow.mermaid', input: { text: FLOW } }]);
  assert.match(r.summary, /Nodes: 7 added\. Edges: 8 added\./);
  await waitDrawn(await latest());
  const b = await screen();
  ids = Object.fromEntries(b.nodes.map((n) => [n.key, n.id]));
  assert.deepEqual((await drawn('data-node')).sort(), Object.values(ids).sort());
  assert.equal((await drawn('data-edge')).length, 8);
  assert.deepEqual(await fcFrame(`[...document.querySelectorAll('[data-label]')].map((e) => e.textContent)`), ['yes', 'no', 'try again', 'already signed in']);
  assert.equal(await fcFrame(`document.getElementById('empty').hidden`), true);
});

await step('위에서 아래로 그린 상자와 화살표가 겹치지 않고, 글자가 상자 안에 들어가며, 화살표가 다른 상자를 지나지 않는다', async () => {
  const g = await geometry();
  assert.deepEqual(g, { boxes: 7, overlap: [], spill: [], inside: true, through: [] });
  // 위에서 아래로: 시작이 가장 위, 끝이 가장 아래
  const ys = await fcFrame(`Object.fromEntries([...document.querySelectorAll('[data-node]')].map((e) => [e.getAttribute('data-node'), e.querySelector('.box').getBoundingClientRect().top]))`);
  assert.ok(ys[ids.start] < ys[ids.ask] && ys[ids.ask] < ys[ids.found] && ys[ids.found] < ys[ids.send] && ys[ids.wait] < ys[ids.done], JSON.stringify(ys));
  await photo('flowchart-tb.png');
});

await step('상자를 누르면 고른 것의 글이 왼쪽 위에 뜨고, 보내지 않아도 AI 의 read_selection 이 고르기만 한 것으로 읽는다', async () => {
  const caps = await main('METHODS.capabilities()');
  assert.equal(caps.conceptPick, true);
  const before = await currentSelection();
  await clickAt(await nodePoint(ids.found));
  await waitFor(async () => /Does an account exist/.test(await fcFrame(`document.getElementById('picked').textContent`)), '판단을 고름');
  assert.match(await fcFrame(`document.querySelector('[data-node="${ids.found}"]').getAttribute('class')`), /sel/);
  const text = await waitFor(async () => { const t = await readSelection(); return new RegExp(`\\(${ids.found}\\) found \\[decision\\] Does an account exist for this email\\? Comes from`).test(t) ? t : null; }, '고르기만 한 것이 읽힘');
  assert.match(text, /Goes to \([^)]+\) [^ ]+ send \[process\] Send a reset link: yes; \([^)]+\) [^ ]+ fail \[process\] Show an error: no\./);
  assert.deepEqual((await currentSelection())?.id, before?.id, '고르기만으로는 선택이 새로 보관되지 않는다');
});

await step('위쪽 칸에 말을 적고 Enter 를 누르면 고른 상자와 함께 가고, read_selection 이 그 상자와 말을 설명한다', async () => {
  await waitFor(() => fcFrame(`!document.getElementById('quickTalk').hidden`), '말할 칸이 뜸');
  await clickAt(await pluginPoint(`document.getElementById('quickSaid')`, '위쪽 말할 칸'));
  await send('Input.insertText', { text: 'What happens if the email is misspelled?' });
  await key('Enter');
  const sel = await waitFor(async () => { const s = await currentSelection(); return s && s.said === 'What happens if the email is misspelled?' ? s : null; }, '코어에 보관된 선택');
  assert.deepEqual(sel.records, [ids.found]);
  const text = await readSelection();
  assert.match(text, /What happens if the email is misspelled\?/);
  assert.match(text, new RegExp(`Selected nodes \\(1\\):\\n- \\(${ids.found}\\) found \\[decision\\]`));
  await waitFor(async () => (await fcFrame(`document.getElementById('quickSaid').value`)) === '', '보낸 뒤 칸이 비워짐');
  await key('Escape');
});

await step('방향 아이콘을 누르면 왼쪽에서 오른쪽으로 다시 그리고, 그 변경이 코어에 남으며, 그때도 겹치지 않는다', async () => {
  await clickButton('Switch to left to right');
  await waitFor(async () => (await screen()).direction === 'LR', '방향이 LR 로 바뀜');
  await waitDrawn(await latest());
  await waitFor(async () => (await fcFrame(`document.getElementById('dirBtn').getAttribute('aria-label')`)) === 'Switch to top to bottom', '아이콘 이름이 바뀜');
  const xs = await fcFrame(`Object.fromEntries([...document.querySelectorAll('[data-node]')].map((e) => [e.getAttribute('data-node'), e.querySelector('.box').getBoundingClientRect().left]))`);
  assert.ok(xs[ids.start] < xs[ids.ask] && xs[ids.ask] < xs[ids.found] && xs[ids.found] < xs[ids.send] && xs[ids.wait] < xs[ids.done], JSON.stringify(xs));
  assert.deepEqual(await geometry(), { boxes: 7, overlap: [], spill: [], inside: true, through: [] });
  await photo('flowchart-lr.png');
});

await step('AI 가 Mermaid 글로 읽어 고쳐 replace 로 다시 넣어도 key 가 같은 노드의 id 가 이어지고, 사람이 고른 방향이 남는다', async () => {
  // AI 가 다음 조작을 보내면 사람의 방향 바꾸기가 합쳐진다. 그 뒤 범위 mermaid 로 읽은 글은 LR 이다
  await aiApply([]);
  const read = (await reads.readConcept(ai, { target: 'mermaid' })).text;
  const text = read.slice(read.indexOf('```mermaid\n') + 11, read.lastIndexOf('```'));
  assert.match(text, /flowchart LR\n/);
  const next = text
    .replace('send[Send a reset link]', 'send[Send a reset link by email]')
    .replace(/\n {4}wait\[\(Token store\)\]/, '')
    .replace('    send --> wait\n', '    send --> done\n')
    .replace('    wait --> done\n', '    fail -->|three times| lock[Lock the account]\n    lock --> done\n');
  const r = await aiApply([{ op: 'flow.mermaid', input: { text: next } }]);
  assert.match(r.summary, /Nodes: 1 added, 1 changed, 5 unchanged, 1 deleted\./);
  const b = await screen();
  const after = Object.fromEntries(b.nodes.map((n) => [n.key, n.id]));
  for (const k of ['start', 'ask', 'found', 'send', 'fail', 'done']) assert.equal(after[k], ids[k], `${k} 의 id 가 이어진다`);
  assert.equal(after.wait, undefined);
  assert.equal(b.direction, 'LR');
  await waitDrawn(await latest());
  assert.deepEqual((await drawn('data-node')).sort(), Object.values(after).sort());
  assert.match(await fcFrame(`document.querySelector('[data-node="${ids.send}"]').textContent`), /Send a reset link by email/);
  ids = after;
});

await step('저장 아이콘에서 SVG 로 저장하면 실제 코어가 보관하고, 내려받은 파일이 보관한 것과 같다', async () => {
  const caps = await main('METHODS.capabilities()');
  assert.ok(caps.output.includes('svg'), JSON.stringify(caps.output));
  await clickButton('Save as a file');
  await clickButton('Save as SVG');
  await waitFor(() => fs.readdirSync(downloads).some((f) => f.endsWith('.svg') && fs.statSync(path.join(downloads, f)).size > 0), '내려받은 SVG 파일');
  await sleep(300);
  const name = fs.readdirSync(downloads).find((f) => f.endsWith('.svg'));
  assert.equal(name, 'Password reset.svg');
  const saved = fs.readFileSync(path.join(downloads, name), 'utf8');
  const outputs = await storage.transaction(doc, (tx) => tx.outputs());
  assert.equal(outputs.length, 1);
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${outputs[0].id}/file`, { headers: { authorization: `Bearer ${humanKey}` } });
  assert.match(res.headers.get('content-type') ?? '', /^image\/svg\+xml/);
  assert.equal(saved, await res.text(), '내려받은 바이트와 보관한 바이트가 같다');
  if (shots) fs.writeFileSync(path.join(shots, 'flowchart.svg'), saved);
  // 긴 글은 여러 줄(tspan)로 나뉘므로 줄을 빈칸으로 이어 본다
  const joined = saved.replace(/<\/tspan><tspan[^>]*>/g, ' ');
  for (const t of ['Start', 'Enter your email address', 'Send a reset link by email', 'Lock the account', 'Done', 'yes', 'no', 'try again', 'three times']) assert.ok(joined.includes(`>${t}<`), t);
  assert.doesNotMatch(saved, /<script/);
  if (shots) fs.writeFileSync(path.join(shots, 'flowchart.svg'), saved);
});

await step('PNG 로 저장하면 코어가 SVG 출력을 그려 PNG 파일을 내려 준다', async () => {
  const caps = await main('METHODS.capabilities()');
  assert.ok(caps.output.includes('png'), JSON.stringify(caps.output));
  await clickButton('Save as a file');
  await clickButton('Save as PNG');
  await waitFor(() => fs.readdirSync(downloads).some((f) => f.endsWith('.png') && fs.statSync(path.join(downloads, f)).size > 0), '내려받은 PNG 파일', 20000);
  await sleep(300);
  const png = fs.readFileSync(path.join(downloads, fs.readdirSync(downloads).find((f) => f.endsWith('.png'))));
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG 파일의 머리');
  assert.equal(Math.max(png.readUInt32BE(16), png.readUInt32BE(20)), 2048);
});

// ---- 접기, 녹화와 재생 순서(설계 12절) ----
const toggleAt = (id) => pluginPoint(`document.querySelector('[data-toggle="${id}"] circle')`, `${id} 의 접기 표시`);
const sideText = () => fcFrame(`document.getElementById('picked').textContent + '\\n' + document.getElementById('playList').textContent`);
let movingSvg = null;

await step('판단의 접기 표시를 누르면 그 뒤의 흐름이 숨고 숨은 상자의 수가 보이며, 다른 길로 닿는 끝 상자는 남고, 다시 누르면 펴진다', async () => {
  // 지금 그림(왼쪽에서 오른쪽): start 에서 ask, found 로 가고 found 에서 send, fail 로 갈라지며 fail 에서 lock 으로 간다. start 에서 done 으로 바로 가는 화살표도 있다
  const toggles = await fcFrame(`[...document.querySelectorAll('[data-toggle]')].map((e) => e.getAttribute('data-toggle')).sort()`);
  assert.deepEqual(toggles, [ids.start, ids.ask, ids.found, ids.send, ids.fail, ids.lock].sort(), '앞으로 가는 화살표가 나가는 상자에만 있다');
  const before = await fcFrame(`Object.fromEntries([...document.querySelectorAll('[data-node]')].map((e) => [e.getAttribute('data-node'), e.querySelector('.box').getAttribute('d')]))`);
  await clickAt(await toggleAt(ids.found));
  await waitFor(async () => (await drawn('data-node')).length === 4, '접은 뒤 상자 넷');
  assert.deepEqual((await drawn('data-node')).sort(), [ids.start, ids.ask, ids.found, ids.done].sort(), 'done 은 start 에서 바로 닿아 남는다');
  assert.equal(await fcFrame(`document.querySelector('[data-toggle="${ids.found}"] text').textContent`), '3');
  const after = await fcFrame(`Object.fromEntries([...document.querySelectorAll('[data-node]')].map((e) => [e.getAttribute('data-node'), e.querySelector('.box').getAttribute('d')]))`);
  for (const id of Object.keys(after)) assert.equal(after[id], before[id], `${id} 는 움직이지 않는다`);
  await photo('flowchart-folded.png');
  await clickAt(await toggleAt(ids.found));
  await waitFor(async () => (await drawn('data-node')).length === 7, '편 뒤 상자 일곱');
});

await step('녹화를 켜고 모두 접은 그림에서 차례로 펴고 다시 접고 확대한 뒤 끝내면 코어에 녹화가 남고, AI 에게 말할 칸이 그 녹화를 고른 채 열린다', async () => {
  await clickButton('Fold all');
  await waitFor(async () => (await drawn('data-node')).length === 1, '시작 상자 하나');
  await clickButton('Record what you fold, unfold and zoom');
  await waitFor(() => fcFrame(`!document.getElementById('recNote').hidden`), '녹화 중 표시');
  assert.equal(await fcFrame(`document.getElementById('dirBtn').disabled`), true, '녹화 중에는 방향을 바꾸지 않는다');
  await sleep(300);
  await clickAt(await toggleAt(ids.start));
  await sleep(700);
  await clickAt(await toggleAt(ids.ask));
  await sleep(600);
  await photo('flowchart-recording.png');
  await clickAt(await toggleAt(ids.found));
  await sleep(600);
  await clickAt(await toggleAt(ids.found));
  await sleep(500);
  await clickAt(await toggleAt(ids.found));
  await sleep(600);
  await clickButton('Zoom in');
  await sleep(300);
  await clickButton('Stop recording');
  const rec = await waitFor(async () => (await screen()).recordings?.[0], '코어에 남은 녹화');
  await waitDrawn(await latest());
  assert.equal(rec.id, 'rec1');
  assert.equal(rec.direction, 'LR');
  const did = rec.recording.events.map((e) => `${e.do}${e.node ? ` ${e.node}` : ''}`);
  assert.deepEqual(did.filter((x) => x !== 'view'), [`unfold ${ids.start}`, `unfold ${ids.ask}`, `unfold ${ids.found}`, `fold ${ids.found}`, `unfold ${ids.found}`], JSON.stringify(did));
  assert.equal(did.at(-1), 'view', '마지막 확대가 보는 곳 바꾸기로 적힌다');
  assert.equal(rec.recording.start.folded.length, 6, '모두 접은 그림에서 시작했다');
  const ats = rec.recording.events.map((e) => e.at);
  assert.ok(ats.every((a, i) => i === 0 || a >= ats[i - 1]) && ats.at(-1) > 2000 && ats.at(-1) < 30000, JSON.stringify(ats));
  // 끝낸 녹화가 고른 것이 되어 말할 칸이 뜬다
  assert.match(await fcFrame(`document.getElementById('picked').textContent`), /Recording \(rec1\) Recording 1/);
  await waitFor(() => fcFrame(`!document.getElementById('quickTalk').hidden`), '말할 칸이 뜸');
  await waitFor(() => fcFrame(`!document.getElementById('panelBtn').hidden`), '옆 칸 버튼이 보임');
  await clickAt(await pluginPoint(`document.getElementById('quickSaid')`, '위쪽 말할 칸'));
  await send('Input.insertText', { text: 'make this play smoothly' });
  await key('Enter');
  const sel = await waitFor(async () => { const s = await currentSelection(); return s && s.said === 'make this play smoothly' ? s : null; }, '코어에 보관된 선택');
  assert.deepEqual(sel.records, ['rec1']);
  const text = await readSelection();
  assert.match(text, /Selected recordings \(1\)/);
  assert.match(text, new RegExp(`at [\\d.]+s unfold ${ids.start} start \\(Start\\)`));
  assert.match(text, new RegExp(`at [\\d.]+s fold ${ids.found} found`));
});

/** 미리보기 그림의 자리와 주소. 다 읽혔을 때만. */
const imgBox = () => fcFrame(`(() => { const i = document.querySelector('#playerPic img'); if (!i || !i.complete || !i.naturalWidth) return null; const b = i.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, nw: i.naturalWidth, nh: i.naturalHeight, src: i.getAttribute('src') }; })()`);
/** 그림 부분만 잘라 찍으면 그 뒤 브라우저가 누르기를 받지 않는다(마인드맵에서 확인). 화면 전체를 찍고 그림 부분의 픽셀만 견준다. */
const shoot = async (b) => {
  const f = await framePos();
  const raw = Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
  const png = screenPixels(raw);
  const [x0, y0, w, h] = [Math.round(f.x + b.x), Math.round(f.y + b.y), Math.floor(b.w), Math.floor(b.h)];
  const n = png.channels;
  const out = Buffer.alloc(w * h * n);
  for (let y = 0; y < h; y += 1) png.pixels.copy(out, y * w * n, ((y0 + y) * png.width + x0) * n, ((y0 + y) * png.width + x0 + w) * n);
  return { hash: createHash('sha256').update(out).digest('hex'), full: raw };
};
const svgOfSrc = (src) => decodeURIComponent(src.replace(/^data:image\/svg\+xml;run=\d+;charset=utf-8,/, ''));

await step('AI 가 녹화를 그대로 재생 순서로 만들면, 옆 칸에서 골라 재생할 때 실제 브라우저의 <img> 안에서 움직이고 끝 모습에서 멈춘다', async () => {
  const r = await aiApply([{ op: 'sequence.add', as: '$sq', input: { recording: 'rec1', name: 'As recorded' } }]);
  assert.match(r.summary, /Wrote playback sequence \(sq1\) "As recorded", from recording rec1 as it is: /);
  await waitDrawn(await latest());
  await waitFor(() => fcFrame(`document.getElementById('toast').hidden`), '알림이 사라짐', 15000);
  if (await fcFrame(`document.getElementById('panel').hidden`)) await clickButton('Side panel (stickers and playback)');
  await clickAt(await pluginPoint(`[...document.querySelectorAll('#playList .play-name')].find((b) => b.textContent.includes('(sq1)'))`, '목록의 재생 순서'));
  await waitFor(async () => /Playback sequence \(sq1\) As recorded/.test(await fcFrame(`document.getElementById('picked').textContent`)), '재생 순서를 고름');
  const steps = await fcFrame(`[...document.querySelectorAll('#playList [data-step] .step-text')].map((e) => e.textContent)`);
  assert.ok(steps.includes('1. Unfold Start') && steps.some((s) => /Fold Does an account exist/.test(s)) && steps.some((s) => s.endsWith('Show a fixed area')), JSON.stringify(steps));
  await clickButton('Play');
  const box = await waitFor(imgBox, '미리보기 그림이 읽힘');
  assert.deepEqual([box.nw, box.nh], [1280, 720]);
  const first = await shoot(box);
  const seconds = Number((await fcFrame(`document.getElementById('playerNote').textContent`)).split(' ')[0]);
  assert.ok(seconds > 2 && seconds < 30, String(seconds));
  await sleep(seconds * 1000 + 800);
  const end = await shoot(box);
  assert.notEqual(first.hash, end.hash, '처음 모습과 끝 모습이 다르다(움직였다)');
  assert.equal((await shoot(box)).hash, end.hash, '끝난 뒤에는 마지막 모습에서 멈춘다');
  if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, 'flowchart-recorded-end.png'), end.full); }
  movingSvg = svgOfSrc(box.src);
  assert.match(movingSvg, /^<svg[^>]* width="1280" height="720"/);
  assert.doesNotMatch(movingSvg, /<script/);
  await key('Escape');
  await waitFor(() => fcFrame(`document.getElementById('player').hidden`), '미리보기가 닫힘');
});

await step('움직이는 SVG 를 저장하면 saveOutput 의 view 로 코어가 만들고, 내려온 파일이 미리보기와 같은 글이며 스크립트가 없다. 투명 배경을 켜면 배경 네모만 빠진다', async () => {
  const caps = await main('METHODS.capabilities()');
  const disabled = () => fcFrame(`document.querySelector('#picked button[aria-label="Save the moving SVG"]').disabled`);
  if (!caps.outputView) {
    assert.equal(await disabled(), true, '받지 않는 호스트에서는 저장 버튼이 꺼져 있다');
    results.push('알림: 이 코어는 저장 요청에 view 를 받지 않아(outputView 없음) 움직이는 SVG 저장은 눌러 보지 못했다');
    return;
  }
  assert.equal(await disabled(), false);
  const before = new Set(fs.readdirSync(downloads));
  await clickButton('Save the moving SVG');
  const name = await waitFor(() => fs.readdirSync(downloads).find((f) => !before.has(f) && f.endsWith('.svg') && fs.statSync(path.join(downloads, f)).size > 0), '내려받은 움직이는 SVG');
  await sleep(300);
  const saved = fs.readFileSync(path.join(downloads, name), 'utf8');
  assert.equal(name, 'Password reset-As recorded.svg');
  assert.equal(saved.replace(/\n<!--[^\n]*-->/, ''), movingSvg, '저장한 파일은 미리보기와 같은 글이다(버전을 적은 주석 한 줄만 더 있다)');
  assert.match(saved, /<!-- aic\.flowchart \d+\.\d+\.\d+; revision h\d+; sequence sq1 -->/);
  assert.match(saved, /<animateTransform /);
  assert.match(saved, /<marker id="fc-arrow" /);
  assert.match(saved, /<rect class="aicsq-background" /);
  assert.doesNotMatch(saved, /<script|javascript:/i);
  // 코어가 보관한 것도 같은 바이트이고, 근거에 재생 순서와 방향이 있다
  const outputs = await storage.transaction(doc, (tx) => tx.outputs());
  const kept = outputs.find((o) => o.fileName === name);
  assert.ok(kept, JSON.stringify(outputs.map((o) => o.fileName)));
  assert.deepEqual([kept.basis.sequence, kept.basis.direction], ['sq1', 'LR']);
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${kept.id}/file`, { headers: { authorization: `Bearer ${humanKey}` } });
  assert.equal(await res.text(), saved);
  if (shots) fs.writeFileSync(path.join(shots, 'flowchart-moving.svg'), saved);
  // 투명 배경
  await clickAt(await pluginPoint(`document.querySelector('#picked .clear-bg input')`, '투명 배경 체크 상자'));
  await waitFor(() => fcFrame(`document.querySelector('#picked .clear-bg input').checked`), '투명 배경이 켜짐');
  await clickButton('Save the moving SVG');
  const name2 = await waitFor(() => fs.readdirSync(downloads).find((f) => f.endsWith('.svg') && /As recorded/.test(f) && fs.statSync(path.join(downloads, f)).size > 0 && fs.readFileSync(path.join(downloads, f), 'utf8') !== saved), '내려받은 투명 배경의 움직이는 SVG');
  await sleep(300);
  const clear = fs.readFileSync(path.join(downloads, name2), 'utf8');
  assert.equal(clear, saved.replace(/\n<rect class="aicsq-background" [^\n]*\/>/, ''), '배경 네모 한 줄만 빠진다');
  await clickAt(await pluginPoint(`document.querySelector('#picked .clear-bg input')`, '투명 배경 체크 상자'));
  await waitFor(async () => !(await fcFrame(`document.querySelector('#picked .clear-bg input').checked`)), '투명 배경이 꺼짐');
});

await step('AI 가 다듬은 재생 순서(처음에 1.5초 쉼)는 재생하면 처음 모습에서 끝 모습으로 움직이고, 다시 재생하면 처음부터 돈다', async () => {
  const r = await aiApply([{
    op: 'sequence.add',
    as: '$sq',
    input: {
      name: 'Smooth',
      start: { folded: ['start', 'ask', 'found', 'send', 'fail', 'lock'], view: 'all' },
      steps: [
        { do: 'wait', seconds: 1.5 },
        { do: 'unfold', node: 'start' },
        { do: 'wait', seconds: 0.5 },
        { do: 'view', target: { node: 'ask' }, seconds: 0.8 },
        { do: 'unfold', node: 'ask', together: true },
        { do: 'wait', seconds: 0.5 },
        { do: 'view', target: 'all', seconds: 0.8 },
        { do: 'unfold', node: 'found', together: true },
      ],
    },
  }]);
  assert.match(r.summary, /Wrote playback sequence \(sq2\) "Smooth": 8 steps, 4\.7 s, plays once\./);
  await waitDrawn(await latest());
  await waitFor(() => fcFrame(`document.getElementById('toast').hidden`), '알림이 사라짐', 15000);
  await clickAt(await pluginPoint(`[...document.querySelectorAll('#playList .play-name')].find((b) => b.textContent.includes('(sq2)'))`, '목록의 재생 순서'));
  await waitFor(async () => /Playback sequence \(sq2\) Smooth/.test(await fcFrame(`document.getElementById('picked').textContent`)), '재생 순서를 고름');
  await clickButton('Play');
  const box = await waitFor(imgBox, '미리보기 그림이 읽힘');
  const first = await shoot(box);
  // 시작 상자를 펴는 중(1.5초에서 2.1초)쯤을 찍어 눈으로 본다
  await sleep(1600);
  const mid = await shoot(box);
  await sleep(3800);
  const end = await shoot(box);
  assert.notEqual(first.hash, end.hash, '처음 모습과 끝 모습이 다르다');
  assert.notEqual(mid.hash, end.hash, '가운데 모습과 끝 모습이 다르다');
  await clickButton('Play again');
  const again = await waitFor(async () => { const b = await imgBox(); return b && b.src !== box.src ? b : null; }, '새 그림으로 바뀜');
  const againShot = await shoot(again);
  assert.equal(againShot.hash, first.hash, '다시 재생하면 처음부터 돈다');
  if (shots) {
    fs.mkdirSync(shots, { recursive: true });
    fs.writeFileSync(path.join(shots, 'flowchart-play-first.png'), first.full);
    fs.writeFileSync(path.join(shots, 'flowchart-play-mid.png'), mid.full);
    fs.writeFileSync(path.join(shots, 'flowchart-play-end.png'), end.full);
    fs.writeFileSync(path.join(shots, 'flowchart-smooth.svg'), svgOfSrc(again.src));
  }
  await key('Escape');
  await waitFor(() => fcFrame(`document.getElementById('player').hidden`), '미리보기가 닫힘');
});

// ---- 스티커(마인드맵과 같다) ----

await step('상자 하나를 골라 스티커 버튼으로 옆 칸을 열고 글을 적어 저장하면 메모와 스티커가 코어에 생기고, 상자 오른쪽 위에 메모 수가 보인다', async () => {
  await key('Escape');
  await clickAt(await nodePoint(ids.send));
  await clickButton('Stickers');
  await clickButton('+ Sticker');
  await clickAt(await pluginPoint(`document.getElementById('stickerText')`, '스티커 글 칸'));
  await send('Input.insertText', { text: 'Ask how long a reset link stays valid' });
  await clickAt(await pluginPoint(`document.getElementById('stickerSave')`, '스티커 저장 버튼'));
  const st = await waitFor(async () => (await screen()).stickers?.find((x) => x.node === ids.send) ?? null, '코어에 생긴 스티커');
  const memos = await reads.readMemos(ai, [st.memo]);
  assert.match(JSON.stringify(memos.memos[0].text), /Ask how long a reset link stays valid/);
  await waitFor(async () => (await fcFrame(`document.querySelector('[data-notes="${ids.send}"]')?.textContent ?? ''`)).startsWith('1'), '상자의 메모 수');
  assert.match(await fcFrame(`document.getElementById('stickers').textContent`), /Ask how long a reset link stays valid/);
  await photo('flowchart-sticker.png');
});

await step('AI 가 스티커가 붙은 상자를 지우면 스티커는 남아 옆 칸의 "Stickers on deleted boxes" 에 보이고, 옆 칸을 닫으면 위쪽 줄에 수가 보인다', async () => {
  await aiApply([
    { op: 'core.memo.add', as: '$m', input: { text: 'Say why the account was not found' } },
    { op: 'sticker.add', input: { memo: '$m', node: ids.lock } },
  ]);
  const gone = await aiApply([{ op: 'node.remove', input: { node: ids.lock } }]);
  assert.match(gone.summary ?? JSON.stringify(gone), /1 sticker attached to it remains/);
  await waitFor(() => fcFrame(`!document.getElementById('orphanBox').hidden`), '지워진 상자의 스티커 칸');
  assert.match(await fcFrame(`document.getElementById('orphans').textContent`), /Say why the account was not found/);
  await photo('flowchart-sticker-orphan.png');
  await clickButton('Side panel (stickers and playback)');
  await waitFor(async () => (await fcFrame(`document.getElementById('panelNote').hidden ? '' : document.getElementById('panelNote').textContent`)) === '1 sticker on deleted boxes', '위쪽 줄의 수');
  await photo('flowchart-sticker-note.png');
});

await step('스티커가 있어도 저장한 SVG 에는 스티커와 메모 글이 없다', async () => {
  // 앞에서 저장한 파일과 이름이 같으면 브라우저가 덮어쓰거나 이름을 바꾸므로, 시각으로 새 파일을 찾는다
  const since = Date.now() - 1000;
  const outputs = (await storage.transaction(doc, (tx) => tx.outputs())).length;
  await clickButton('Save as a file');
  await clickButton('Save as SVG');
  await waitFor(async () => (await storage.transaction(doc, (tx) => tx.outputs())).length > outputs, '코어가 보관한 새 SVG');
  const name = await waitFor(() => fs.readdirSync(downloads).find((f) => f.endsWith('.svg') && fs.statSync(path.join(downloads, f)).mtimeMs >= since && fs.statSync(path.join(downloads, f)).size > 0) ?? null, '새로 내려받은 SVG 파일');
  await sleep(300);
  const saved = fs.readFileSync(path.join(downloads, name), 'utf8');
  assert.doesNotMatch(saved, /data-notes|memo-badge|reset link stays valid|account was not found/);
});

// ---- 링크(core.link.add, 마인드맵과 같다) ----

await step('AI 가 상자에서 같은 작업의 다른 화면(마인드맵)의 노드로 링크를 걸면 상자 왼쪽 위에 표시가 보이고, 누르면 상자 옆 칸에 대상의 글이 보이며, 접고 펴고 Esc 로 닫힌다', async () => {
  await key('Escape');
  const added = await engine.addInstance(ai, { requestId: `ai-${(reqNo += 1)}`, base: await latest(), package: 'aic.mindmap', title: 'Account rules' });
  assert.equal(added.ok, true, JSON.stringify(added));
  const made = await aiApply([
    { op: 'node.add', as: '$root', input: { title: 'Reset rules' } },
    { op: 'node.add', as: '$rule', input: { parent: '$root', title: 'A reset link expires after 30 minutes' } },
  ], added.instance);
  await aiApply([{ op: 'core.link.add', input: { from: ids.found, targets: [made.ids.$rule], label: 'Rules' } }], 'p1');
  await waitDrawn(await latest());
  await waitFor(async () => (await drawn('data-link-mark')).join() === ids.found, '판단 상자의 링크 표시', 15000);
  // 표시는 판단(마름모)의 왼쪽 위 테두리 위에 있다
  const where = await fcFrame(`(() => { const m = document.querySelector('[data-link-mark="${ids.found}"] circle').getBoundingClientRect(); const b = document.querySelector('[data-node="${ids.found}"] .box').getBoundingClientRect(); return { dx: m.left + m.width / 2 - (b.left + b.width / 4), dy: m.top + m.height / 2 - (b.top + b.height / 4), label: document.querySelector('[data-link-mark="${ids.found}"]').getAttribute('aria-label') }; })()`);
  assert.ok(Math.abs(where.dx) < 6 && Math.abs(where.dy) < 6, JSON.stringify(where));
  assert.equal(where.label, 'Show the linked records: Rules: Account rules: 1 record');
  await clickAt(await pluginPoint(`document.querySelector('[data-link-mark="${ids.found}"] circle')`, '링크 표시'));
  const popText = () => fcFrame(`document.getElementById('linkPop').hidden ? '' : document.getElementById('linkPop').textContent`);
  await waitFor(async () => /Rules/.test(await popText()) && /A reset link expires after 30 minutes/.test(await popText()), '링크 칸의 대상 글');
  // 칸은 상자와 겹치지 않고 그림 칸 안에 있다
  const box = await fcFrame(`(() => { const p = document.getElementById('linkPop').getBoundingClientRect(); const b = document.querySelector('[data-node="${ids.found}"] .box').getBoundingClientRect(); const c = document.getElementById('canvas').getBoundingClientRect(); return { beside: p.left >= b.right || p.right <= b.left || p.top >= b.bottom || p.bottom <= b.top, inside: p.left >= c.left && p.right <= c.right && p.top >= c.top && p.bottom <= c.bottom }; })()`);
  assert.deepEqual(box, { beside: true, inside: true });
  assert.equal(await fcFrame(`document.querySelector('[data-link-mark="${ids.found}"]').getAttribute('aria-expanded')`), 'true');
  await photo('flowchart-link.png');
  // 링크의 머리를 누르면 접히고 다시 누르면 펴진다
  await clickAt(await pluginPoint(`document.querySelector('#linkPop .aic-links-head')`, '링크 칸의 머리'));
  await waitFor(async () => /Rules/.test(await popText()) && !/expires after 30 minutes/.test(await popText()), '접힌 링크');
  await clickAt(await pluginPoint(`document.querySelector('#linkPop .aic-links-head')`, '링크 칸의 머리'));
  await waitFor(async () => /expires after 30 minutes/.test(await popText()), '다시 편 링크');
  await key('Escape');
  await waitFor(() => fcFrame(`document.getElementById('linkPop').hidden`), 'Esc 로 닫힌 칸');
  // 다시 열고 빈 곳을 누르면 닫힌다
  await clickAt(await pluginPoint(`document.querySelector('[data-link-mark="${ids.found}"] circle')`, '링크 표시'));
  await waitFor(() => fcFrame(`!document.getElementById('linkPop').hidden`), '다시 연 칸');
  const corner = await fcFrame(`(() => { const c = document.getElementById('canvas').getBoundingClientRect(); return { x: c.left + 8, y: c.bottom - 8 }; })()`);
  const f = await framePos();
  await clickAt({ x: f.x + corner.x, y: f.y + corner.y });
  await waitFor(() => fcFrame(`document.getElementById('linkPop').hidden`), '빈 곳을 눌러 닫힌 칸');
});

await step('링크가 있어도 저장한 SVG 에는 링크 표시와 대상의 글이 없다', async () => {
  const since = Date.now() - 1000;
  const outputs = (await storage.transaction(doc, (tx) => tx.outputs())).length;
  await clickButton('Save as a file');
  await clickButton('Save as SVG');
  await waitFor(async () => (await storage.transaction(doc, (tx) => tx.outputs())).length > outputs, '코어가 보관한 새 SVG');
  const name = await waitFor(() => fs.readdirSync(downloads).find((f) => f.endsWith('.svg') && fs.statSync(path.join(downloads, f)).mtimeMs >= since && fs.statSync(path.join(downloads, f)).size > 0) ?? null, '새로 내려받은 SVG 파일');
  await sleep(300);
  const saved = fs.readFileSync(path.join(downloads, name), 'utf8');
  assert.match(saved, />Does an account</);
  assert.doesNotMatch(saved, /link-mark|linkPop|Rules|expires after 30 minutes/);
});

if (shots) {
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await photo('flowchart-lr-dark.png');
}

for (const r of results) console.log(r);
if (problems.length) { console.log(`브라우저 오류 ${problems.length}개:\n${problems.join('\n')}`); process.exitCode = 1; }
else console.log('브라우저 콘솔 오류: 없음');
// Windows 에서 kill 만으로는 브라우저가 남아 다음 실행이 같은 포트의 옛 브라우저에 붙는다. 먼저 브라우저에게 끄라고 한다
await Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]);
ws.close();
browser.kill();
await server.close();
await storage.close();
await sleep(300);
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch {}
process.exit(process.exitCode ?? 0);
