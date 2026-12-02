// 실제 코어와 실제 호스트 화면으로 순서도 화면을 눌러 본다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-flowchart/check/core.check.mjs
// 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다. 포트는 AIC_PORT, 기본 4631. 브라우저는 그다음 번호).
// AI 의 조작과 read_selection 은 코어의 Engine 과 Generations 를 직접 부른다. 사람의 일은 모두 화면을 누르고 글자를 쳐서 한다.
// Edge 나 Chrome 이 필요하다(AIC_BROWSER). 화면 사진을 남기려면 AIC_SHOTS 에 폴더를 적는다. 브라우저 프로필과 내려받은 파일은
// AIC_CHECK_TMP(없으면 운영체제의 임시 폴더) 아래의 새 폴더에 두고 끝나면 지운다.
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
const plugins = new Map([[plugin.manifest.id, plugin]]);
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
async function aiApply(steps) {
  const r = await engine.apply(ai, { requestId: `ai-${(reqNo += 1)}`, base: await latest(), steps });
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
const fcFrame = (expr) => inFrame((f) => /\/plugin\/aic\.flowchart\/ui\//.test(f.url), expr);
const framePos = () => main(`(() => { const b = document.getElementById('view').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
const mouse = (type, p) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
async function clickAt(q) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, buttons: 0 }); await mouse('mousePressed', q); await mouse('mouseReleased', q); await sleep(100); }
async function pluginPoint(selectorExpr, what) {
  const b = await waitFor(() => fcFrame(`(() => { const b = ${selectorExpr}; if (!b || b.disabled) return null; const r = b.getBoundingClientRect(); if (!r.width) return null; return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`), what);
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
