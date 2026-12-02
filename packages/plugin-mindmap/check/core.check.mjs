// 실제 코어와 실제 호스트 화면으로 마인드맵 화면을 눌러 본다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-mindmap/check/core.check.mjs
// 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다. 포트는 AIC_PORT, 기본 4495).
// AI 의 조작과 read_selection 은 코어의 Engine 과 Generations 를 직접 부른다. 사람의 일은 모두 화면을 누르고 글자를 쳐서 한다.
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
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import '../src/load.ts';

/** 브라우저가 찍은 PNG(8비트 RGB 나 RGBA, 줄 엇갈림 없음)의 픽셀. 화면의 한 부분을 견줄 때 쓴다. */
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
const PORT = Number(process.env.AIC_PORT ?? 4495);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-mindmap-core-'));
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
const made = await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: '마인드맵 확인', plugin: 'aic.mindmap' });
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
const nodeTitled = async (title) => (await screen()).nodes.find((n) => n.title === title);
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
const mmFrame = (expr) => inFrame((f) => /\/plugin\/aic\.mindmap\/ui\//.test(f.url), expr);
const framePos = () => main(`(() => { const b = document.getElementById('view').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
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
  const b = await waitFor(() => mmFrame(`(() => { const b = ${selectorExpr}; if (!b || b.disabled) return null; b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`), what);
  const f = await framePos();
  return { x: f.x + b.x, y: f.y + b.y };
}
const clickButton = async (label) => clickAt(await pluginPoint(`[...document.querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(label)} || x.getAttribute('aria-label') === ${JSON.stringify(label)})`, `${label} 버튼`));
async function typeInto(aria, text) {
  await clickAt(await pluginPoint(`document.querySelector('[aria-label=${JSON.stringify(aria)}]')`, `${aria} 칸`));
  await mmFrame(`(() => { const e = document.querySelector('[aria-label=${JSON.stringify(aria)}]'); e.select && e.select(); return true; })()`);
  await send('Input.insertText', { text });
}
// 고른 것의 이름과 도구(그림 왼쪽 위)와 옆 칸의 글
const sideText = () => mmFrame(`document.getElementById('picked').textContent + '\\n' + document.getElementById('panel').textContent`);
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

const KEYS = { Tab: 9, Enter: 13, F2: 113, Delete: 46, Escape: 27 };
async function key(k) {
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: KEYS[k], nativeVirtualKeyCode: KEYS[k] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: KEYS[k], nativeVirtualKeyCode: KEYS[k] });
  await sleep(150);
}
const inputOpen = () => mmFrame(`(() => { const e = document.getElementById('nameInput'); return !e.hidden && document.activeElement === e; })()`);
/** 열린 이름 칸에 글자를 치고 Enter 로 저장한다. */
async function typeName(text) {
  await waitFor(inputOpen, '이름 칸이 열리고 글자를 받을 준비가 됨');
  await send('Input.insertText', { text });
  await key('Enter');
}
const nodePoint = (id) => pluginPoint(`document.querySelector('[data-node="${id}"] rect')`, `노드 ${id}`);
const drawnNodes = () => mmFrame(`[...document.querySelectorAll('[data-node]')].map((e) => e.getAttribute('data-node')).sort()`);
const nodeOf = async (id) => (await screen()).nodes.find((n) => n.id === id);
const aiBody = async () => (await reads.readConcept(ai, null, null, { forScreen: true })).body;

await step('빈 화면에서 사람이 가운데 주제를 적으면 실제 코어가 저장하고 화면이 그린다', async () => {
  await waitFor(() => mmFrame(`!document.getElementById('empty').hidden`), '빈 화면 안내', 15000);
  await clickButton('Write the center topic');
  await typeName('새 소설의 세계');
  const root = await waitFor(() => nodeTitled('새 소설의 세계'), '가운데 주제');
  assert.deepEqual([root.id, root.parent, root.side], ['n1', null, null]);
  await waitDrawn(await latest());
  assert.deepEqual(await drawnNodes(), ['n1']);
});

await step('옆 칸은 숨긴 채 시작해 그림이 화면 전체를 쓰고, 고른 노드의 도구는 아이콘으로 뜨며, 버튼으로 옆 칸과 쓰는 법을 연다', async () => {
  const box = () => mmFrame(`(() => { const r = (id) => { const e = document.getElementById(id); const b = e.getBoundingClientRect(); return { w: Math.round(b.width), shown: !e.hidden && b.width > 0 }; }; return { canvas: r('canvas'), stage: r('stage'), panel: r('panel'), picked: r('picked'), help: r('helpBox'), body: document.body.getBoundingClientRect().width }; })()`);
  const a = await box();
  assert.equal(a.panel.shown, false, '옆 칸은 숨겨져 있다');
  assert.ok(a.canvas.w >= a.body - 16, `그림 칸이 화면 폭을 쓴다: ${a.canvas.w} / ${a.body}`);
  assert.equal(a.picked.shown, true, '방금 만든 가운데 주제가 골라져 도구가 떠 있다');
  const tools = await mmFrame(`[...document.querySelectorAll('#picked button')].map((b) => ({ label: b.getAttribute('aria-label'), text: b.textContent, w: Math.round(b.getBoundingClientRect().width) }))`);
  assert.deepEqual(tools.map((t) => t.label), ['Rename', '+ Node below', 'Connect', 'Show stickers', 'Tell the AI']);
  assert.ok(tools.every((t) => t.text === '' && t.w > 0 && t.w <= 34), JSON.stringify(tools));
  await clickButton('How to use');
  assert.equal((await box()).help.shown, true);
  assert.match(await mmFrame(`document.getElementById('helpBox').innerText`), /Tab adds a node below/);
  await clickButton('How to use');
  assert.equal((await box()).help.shown, false);
  await clickButton('Open side panel');
  const b = await box();
  assert.equal(b.panel.shown, true);
  assert.equal(b.canvas.w, a.canvas.w, '옆 칸은 그림 위에 겹쳐 열려 그림 칸의 폭이 그대로다');
  await clickButton('Close side panel');
  assert.equal((await box()).panel.shown, false);
  await clickButton('Open side panel');
  // 버튼에 남은 초점을 그림으로 돌려놓는다
  await clickAt(await nodePoint('n1'));
});

await step('키보드로 잇는다: Tab 으로 아래 노드, Enter 로 형제 노드', async () => {
  await key('Tab');
  await typeName('인물');
  await waitFor(() => nodeTitled('인물'), '인물');
  await waitDrawn(await latest());
  await key('Enter');
  await typeName('장소');
  await waitFor(() => nodeTitled('장소'), '장소');
  await waitDrawn(await latest());
  const [a, b] = [await nodeTitled('인물'), await nodeTitled('장소')];
  assert.deepEqual([a.parent, a.side, b.parent, b.side], ['n1', 'right', 'n1', 'right'], '형제는 같은 쪽에 놓인다');
  assert.deepEqual(await drawnNodes(), ['n1', 'n2', 'n3']);
});

await step('AI 가 가지를 더하고 연결선을 그으면 사람 화면에 나타난다', async () => {
  const r = await aiApply([
    { op: 'node.add', as: '$a', input: { parent: 'n2', title: '주인공' } },
    { op: 'node.add', as: '$b', input: { parent: 'n2', title: '적대자' } },
    { op: 'node.move', input: { node: 'n3', side: 'left' } },
    { op: 'node.add', as: '$c', input: { parent: 'n3', title: '항구 도시' } },
    { op: 'link.add', input: { from: '$b', to: '$c', label: '지배한다' } },
  ]);
  await waitDrawn(await latest());
  assert.deepEqual(await drawnNodes(), ['n1', 'n2', 'n3', r.ids.$a, r.ids.$b, r.ids.$c].sort());
  assert.equal(await mmFrame(`document.querySelector('[data-link="ln1"] .link-label').textContent`), '지배한다');
  // 왼쪽 가지는 가운데의 왼쪽에, 오른쪽 가지는 오른쪽에 그려진다
  const xs = await mmFrame(`Object.fromEntries(['n1','n2','n3'].map((id) => [id, document.querySelector('[data-node="' + id + '"] rect').getBoundingClientRect().left]))`);
  assert.ok(xs.n3 < xs.n1 && xs.n1 < xs.n2, JSON.stringify(xs));
  // 노드끼리 겹치지 않고 모두 그림 칸 안에 보인다
  const fit = await mmFrame(`(() => { const c = document.getElementById('canvas').getBoundingClientRect(); const rs = [...document.querySelectorAll('[data-node] rect')].map((e) => e.getBoundingClientRect()); return { inside: rs.every((r) => r.left >= c.left && r.right <= c.right && r.top >= c.top && r.bottom <= c.bottom), overlap: rs.some((a, i) => rs.some((b, j) => i < j && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)) }; })()`);
  assert.deepEqual(fit, { inside: true, overlap: false });
  // 글자 너비를 어림해 정한 상자 안에 실제 글자가 들어간다
  const spill = await mmFrame(`[...document.querySelectorAll('[data-node]')].filter((g) => { const r = g.querySelector('rect').getBoundingClientRect(); const t = g.querySelector('text').getBoundingClientRect(); return t.left < r.left || t.right > r.right || t.top < r.top || t.bottom > r.bottom; }).map((g) => g.getAttribute('data-node'))`);
  assert.deepEqual(spill, [], '글자가 상자 밖으로 나간 노드');
});

// 코어는 선택을 사람 화면과 같은 상태로 설명한다(032 3.4절, 30절 3번). 사람이 방금 만든 노드가 아직 공통 history 에 들지 않아
// AI 의 상태에는 없어도, 가리켜 보내면 지금 그림으로 설명되어야 한다
await step('사람이 방금 만든 노드를 가리켜 보내면, AI 가 아직 합치지 않았어도 read_selection 이 지금 그림으로 설명한다', async () => {
  await clickAt(await nodePoint('n3'));
  await waitFor(async () => /\(n3\) 장소/.test(await sideText()), '장소를 고름');
  await key('Tab');
  await typeName('등대');
  const made = await waitFor(() => nodeTitled('등대'), '등대');
  await waitDrawn(await latest());
  assert.equal((await aiBody()).nodes.some((n) => n.id === made.id), false, 'AI 의 상태에는 아직 등대가 없다');
  await waitFor(async () => new RegExp(`\\(${made.id}\\) 등대`).test(await sideText()), '새 노드가 골라짐');
  await clickAt(await pluginPoint(`document.getElementById('said')`, '할 말 칸'));
  await send('Input.insertText', { text: '여기를 더 나눠 줘' });
  await clickButton('Send selection and words');
  const sel = await waitFor(async () => { const s = await currentSelection(); return s && s.said === '여기를 더 나눠 줘' ? s : null; }, '코어에 보관된 선택');
  assert.deepEqual(sel.records, [made.id]);
  const text = await readSelection();
  assert.match(text, /설명한 상태: 사람 화면과 같다/);
  assert.match(text, new RegExp(`\\(${made.id}\\) 등대: path 새 소설의 세계 > 장소 > 등대\\. It has no nodes under it\\.`));
  assert.match(text, /여기를 더 나눠 줘/);
  assert.equal((await aiBody()).nodes.some((n) => n.id === made.id), false, '읽기만 했으므로 AI 의 상태는 그대로다');
  // AI 가 그 기준으로 조작을 보내면 사람의 변경이 합쳐지고, 가리킨 노드 아래에 가지가 생긴다
  await aiApply([{ op: 'node.add', input: { parent: made.id, title: '등대지기' } }]);
  await waitDrawn(await latest());
  assert.equal((await nodeTitled('등대지기')).parent, made.id);
});

await step('사람이 노드를 끌어 다른 노드 위에 놓으면 그 아래로 옮겨진다', async () => {
  const hero = await nodeTitled('주인공');
  await dragPage(await nodePoint(hero.id), await nodePoint('n3'));
  await waitFor(async () => (await nodeOf(hero.id)).parent === 'n3', '주인공이 장소 아래로 감');
  await waitDrawn(await latest());
  // 왼쪽 가지 아래로 갔으니 가운데의 왼쪽에 그려진다
  const xs = await mmFrame(`['n1', ${JSON.stringify(hero.id)}].map((id) => document.querySelector('[data-node="' + id + '"] rect').getBoundingClientRect().left)`);
  assert.ok(xs[1] < xs[0], JSON.stringify(xs));
});

// 스티커는 트리와 같다. 본체는 코어의 메모이고, 붙이는 요청이 새 메모를 같은 요청에서 만든다(999 2.1절)
await step('사람이 노드에 스티커를 붙이면 메모함에 새 메모가 생기고 노드에 메모 수가 보이며, 스티커 안에서 글을 고친다', async () => {
  await clickAt(await nodePoint('n2'));
  await waitFor(async () => /No stickers on \(n2\) 인물/.test(await sideText()), '인물을 고름');
  await clickButton('+ Sticker');
  await waitFor(() => mmFrame(`(() => { const e = document.getElementById('stickerText'); return !document.getElementById('stickerForm').hidden && document.activeElement === e; })()`), '스티커 글 칸');
  await send('Input.insertText', { text: '인물은 다섯 명을 넘기지 않는다' });
  await clickButton('Save');
  const memo = await waitFor(async () => (await reads.readMemos(ai)).memos.find((m) => /다섯 명/.test(JSON.stringify(m.text))), '메모함의 새 메모');
  assert.equal(memo.stickers, 1);
  await waitDrawn(await latest());
  assert.equal(await mmFrame(`document.querySelector('[data-notes="n2"] text').textContent`), '1');
  assert.match(await sideText(), /인물은 다섯 명을 넘기지 않는다/);
  const st = (await screen()).stickers[0];
  assert.deepEqual([st.memo, st.node], [memo.id, 'n2']);
  // AI 가 사람의 변경을 합친 뒤 읽는 글에 스티커와 메모가 함께 나온다
  await aiApply([]);
  await waitDrawn(await latest());
  const text =(await reads.readConcept(ai)).text;
  assert.match(text, new RegExp(`Sticker \\(${st.id}\\)[^\\n]*: memo ${memo.id}`));
  assert.match(text, /인물은 다섯 명을 넘기지 않는다/);
  // 스티커 안에서 글을 고치면 메모함의 메모가 바뀐다
  await clickButton('Edit');
  await waitFor(() => mmFrame(`document.getElementById('stickerText').value === '인물은 다섯 명을 넘기지 않는다'`), '고치는 칸에 메모의 글');
  await send('Input.insertText', { text: ' 조연은 따로 적는다' });
  await clickButton('Save');
  await waitFor(async () => /조연은 따로 적는다/.test(JSON.stringify((await reads.readMemos(ai)).memos.find((m) => m.id === memo.id).text)), '메모의 글이 바뀜');
  await waitDrawn(await latest());
  assert.match(await sideText(), /조연은 따로 적는다/);
});

await step('접으면 아래 노드가 사라지고 그 수가 적히며, 다시 누르면 펴진다', async () => {
  const before = (await drawnNodes()).length;
  await clickAt(await pluginPoint(`document.querySelector('[data-toggle="n3"] circle')`, '장소의 접기'));
  await waitFor(async () => (await drawnNodes()).length < before, '접힘');
  assert.equal(await mmFrame(`document.querySelector('[data-toggle="n3"] text').textContent`), '4', '장소 아래 노드는 항구 도시, 등대, 등대지기, 주인공이다');
  await clickAt(await pluginPoint(`document.querySelector('[data-toggle="n3"] circle')`, '장소의 펴기'));
  await waitFor(async () => (await drawnNodes()).length === before, '펴짐');
});

await step('[Fold all] 을 누르면 가운데 주제 하나만 남고, 가운데의 아래쪽 동그라미로 펴면 1차 가지가 나오며, [Unfold all] 로 모두 돌아온다', async () => {
  const before = (await drawnNodes()).length;
  const photo = async (name) => {
    if (!shots) return;
    fs.mkdirSync(shots, { recursive: true });
    await sleep(200);
    const s = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, name), Buffer.from(s.data, 'base64'));
  };
  await clickButton('Fold all');
  await waitFor(async () => JSON.stringify(await drawnNodes()) === '["n1"]', '가운데 주제만 남음');
  assert.equal(await mmFrame(`document.querySelector('[data-toggle="n1"] text').textContent`), String(before - 1), '접힌 가운데는 나머지 노드 수를 적는다');
  // 동그라미는 가운데 주제의 아래쪽 가운데에 있다(실제로 그린 위치)
  const at = await mmFrame(`(() => { const r = document.querySelector('[data-node="n1"] rect').getBoundingClientRect(); const c = document.querySelector('[data-toggle="n1"] circle').getBoundingClientRect(); return { mid: r.left + r.width / 2, bottom: r.bottom, cx: c.left + c.width / 2, top: c.top }; })()`);
  assert.ok(Math.abs(at.cx - at.mid) < 1.5 && at.top >= at.bottom - 1, JSON.stringify(at));
  await photo('mindmap-fold-all.png');
  await clickAt(await pluginPoint(`document.querySelector('[data-toggle="n1"] circle')`, '가운데 주제의 펴기'));
  const first = (await screen()).nodes.filter((n) => n.parent === 'n1').map((n) => n.id);
  await waitFor(async () => JSON.stringify(await drawnNodes()) === JSON.stringify(['n1', ...first].sort()), '가운데 주제와 1차 가지만 보임');
  await photo('mindmap-center-unfolded.png');
  await clickButton('Unfold all');
  await waitFor(async () => (await drawnNodes()).length === before, '모두 펴짐');
});

await step('사람이 노드를 고르기만 하고 보내지 않아도 AI 의 read_selection 이 "고르기만 한 것" 으로 읽고, 풀면 사라진다', async () => {
  const caps = await main('METHODS.capabilities()');
  assert.equal(caps.conceptPick, true);
  const before = await currentSelection();
  await clickAt(await nodePoint('n2'));
  await waitFor(async () => /\(n2\) 인물/.test(await sideText()), '인물을 고름');
  const text = await waitFor(async () => { const t = await readSelection(); return /화면에서 지금 고른 것\(보내지 않음\)/.test(t) && /\(n2\) 인물/.test(t) ? t : null; }, '고르기만 한 것이 읽힘');
  assert.match(text, /\(n2\) 인물: path 새 소설의 세계 > 인물/);
  assert.deepEqual((await currentSelection())?.id, before?.id, '고르기만으로는 선택이 새로 보관되지 않는다');
  await key('Escape');
  await waitFor(async () => !/\(n2\) 인물: path/.test(await readSelection()), '고른 것을 풀면 사라짐');
});

await step('노드를 고르면 그림 왼쪽 위에 AI 에게 말할 칸이 바로 뜨고, 글을 적어 Enter 를 누르면 고른 노드와 함께 간다', async () => {
  const quickShown = () => mmFrame(`!document.getElementById('quickTalk').hidden`);
  assert.equal(await quickShown(), false, '고른 것이 없으면 뜨지 않는다');
  await clickAt(await nodePoint('n2'));
  await waitFor(quickShown, '말할 칸이 뜸');
  await clickAt(await pluginPoint(`document.getElementById('quickSaid')`, '위쪽 말할 칸'));
  await send('Input.insertText', { text: '인물을 셋으로 나눠 줘' });
  assert.equal(await mmFrame(`document.getElementById('said').value`), '인물을 셋으로 나눠 줘', '옆 칸의 글과 같다');
  await key('Enter');
  const sel = await waitFor(async () => { const s = await currentSelection(); return s && s.said === '인물을 셋으로 나눠 줘' ? s : null; }, '코어에 보관된 선택');
  assert.deepEqual(sel.records, ['n2']);
  await waitFor(async () => (await mmFrame(`document.getElementById('quickSaid').value`)) === '', '보낸 뒤 칸이 비워짐');
  await key('Escape');
  await key('Escape');
  await waitFor(async () => !(await quickShown()), '고른 것을 풀면 사라짐');
});

await step('코어가 밝힌 기능대로 SVG 로 저장하면 실제 코어가 보관하고, 내려받은 파일이 보관한 것과 같다', async () => {
  const caps = await main('METHODS.capabilities()');
  assert.equal(caps.conceptSelection, true);
  assert.ok(caps.output.includes('svg'), JSON.stringify(caps.output));
  await clickButton('Save as a file');
  await clickButton('Save as SVG');
  await waitFor(() => fs.readdirSync(downloads).some((f) => f.endsWith('.svg') && fs.statSync(path.join(downloads, f)).size > 0), '내려받은 SVG 파일');
  await sleep(300);
  const file = path.join(downloads, fs.readdirSync(downloads).find((f) => f.endsWith('.svg')));
  const saved = fs.readFileSync(file, 'utf8');
  const outputs = await storage.transaction(doc, (tx) => tx.outputs());
  assert.equal(outputs.length, 1);
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${outputs[0].id}/file`, { headers: { authorization: `Bearer ${humanKey}` } });
  assert.match(res.headers.get('content-type') ?? '', /^image\/svg\+xml/);
  assert.equal(saved, await res.text(), '내려받은 바이트와 보관한 바이트가 같다');
  assert.match(saved, /^<svg[\s>]/);
  for (const title of ['새 소설의 세계', '인물', '장소', '주인공', '적대자', '항구 도시', '등대', '등대지기', '지배한다']) assert.ok(saved.includes(`>${title}<`), title);
  assert.doesNotMatch(saved, /<script/);
  if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, 'mindmap.svg'), saved); }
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
  const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  assert.equal(Math.max(w, h), 2048, `${w}x${h}`);
  if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, 'mindmap.png'), png); }
});

// 녹화, AI 가 다듬은 재생 순서, 움직이는 SVG(032 39절). 사람의 일은 화면을 눌러서 하고, AI 의 일은 코어를 직접 부른다
let movingSvg = null;
await step('녹화를 켜고 접고 펴고 확대한 뒤 끝내면 코어에 녹화가 남고, 그 녹화를 가리켜 말하면 read_selection 이 시각과 한 일을 읽는다', async () => {
  await clickButton('Record what you unfold, fold and zoom');
  await waitFor(() => mmFrame(`!document.getElementById('recNote').hidden`), '녹화 중 표시');
  await sleep(300);
  await clickAt(await pluginPoint(`document.querySelector('[data-toggle="n3"] circle')`, '장소의 접기'));
  await sleep(700);
  await clickAt(await pluginPoint(`document.querySelector('[data-toggle="n3"] circle')`, '장소의 펴기'));
  await sleep(600);
  await clickButton('Zoom in');
  await sleep(300);
  await clickButton('Stop recording');
  const rec = await waitFor(async () => (await screen()).recordings[0], '코어에 남은 녹화');
  await waitDrawn(await latest());
  assert.equal(rec.id, 'rec1');
  const did = rec.recording.events.map((e) => `${e.do}${e.node ? ` ${e.node}` : ''}`);
  assert.deepEqual(did.filter((x) => x !== 'view'), ['fold n3', 'unfold n3'], JSON.stringify(did));
  assert.equal(did.at(-1), 'view', '마지막 확대가 보는 곳 바꾸기로 적힌다');
  const ats = rec.recording.events.map((e) => e.at);
  assert.ok(ats.every((a, i) => i === 0 || a >= ats[i - 1]) && ats.at(-1) > 1200 && ats.at(-1) < 20000, JSON.stringify(ats));
  // 끝낸 녹화가 고른 것이 되어 말할 칸이 뜬다
  assert.match(await sideText(), /Recording \(rec1\) Recording 1/);
  await waitFor(() => mmFrame(`!document.getElementById('quickTalk').hidden`), '말할 칸이 뜸');
  await clickAt(await pluginPoint(`document.getElementById('quickSaid')`, '위쪽 말할 칸'));
  await send('Input.insertText', { text: '부드럽게 이어지게 다듬어 줘' });
  await key('Enter');
  const sel = await waitFor(async () => { const s = await currentSelection(); return s && s.said === '부드럽게 이어지게 다듬어 줘' ? s : null; }, '코어에 보관된 선택');
  assert.deepEqual(sel.records, ['rec1']);
  const text = await readSelection();
  assert.match(text, /Selected recordings \(1\)/);
  assert.match(text, /at [\d.]+s fold n3 \(장소\)\n {2}at [\d.]+s (?:view box[^\n]*\n {2}at [\d.]+s )?unfold n3 \(장소\)/);
});

await step('AI 가 쓴 재생 순서를 화면에서 재생하면 실제 브라우저의 <img> 안에서 처음 모습에서 끝 모습으로 움직이고, 다시 재생하면 처음부터 돈다', async () => {
  const r = await aiApply([{
    op: 'sequence.add',
    as: '$sq',
    input: {
      name: '장소 먼저',
      start: { folded: ['n2', 'n3'], view: 'all' },
      steps: [
        { do: 'wait', seconds: 1.5 },
        { do: 'view', target: { node: 'n3' }, seconds: 0.8 },
        { do: 'unfold', node: 'n3', together: true },
        { do: 'wait', seconds: 0.5 },
        { do: 'view', target: 'all', seconds: 0.8 },
        { do: 'unfold', node: 'n2', together: true },
      ],
    },
  }]);
  assert.match(r.summary, /Wrote playback sequence \(sq1\) "장소 먼저": 6 steps, 3\.6 s, plays once\./);
  await waitDrawn(await latest());
  // 옆 칸의 목록에서 고르고 재생한다
  await clickAt(await pluginPoint(`[...document.querySelectorAll('#playList .play-name')].find((b) => b.textContent.includes('(sq1)'))`, '목록의 재생 순서'));
  await waitFor(async () => /Playback sequence \(sq1\) 장소 먼저/.test(await mmFrame(`document.getElementById('picked').textContent`)), '재생 순서를 고름');
  assert.deepEqual(await mmFrame(`[...document.querySelectorAll('#playList [data-step] .step-text')].map((e) => e.textContent)`), ['1. Wait', '2. Show 장소 and below', '3. Unfold 장소 (with the step before)', '4. Wait', '5. Show everything', '6. Unfold 인물 (with the step before)']);
  const imgBox = () => mmFrame(`(() => { const i = document.querySelector('#playerPic img'); if (!i || !i.complete || !i.naturalWidth) return null; const b = i.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, nw: i.naturalWidth, nh: i.naturalHeight, src: i.getAttribute('src') }; })()`);
  // 그림 부분만 잘라 찍으면(clip) 그 뒤 브라우저가 누르기를 받지 않는다. 화면 전체를 찍고 그림 부분의 픽셀만 꺼내 견준다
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
  // 앞 단계의 "Sent selection" 알림이 그림의 아래쪽을 가리면 처음 모습의 사진이 달라진다. 사라진 뒤에 재생한다
  await waitFor(() => mmFrame(`document.getElementById('toast').hidden`), '알림이 사라짐');
  await clickButton('Play');
  const box = await waitFor(imgBox, '미리보기 그림이 읽힘');
  assert.deepEqual([box.nw, box.nh], [1280, 720]);
  const first = await shoot(box);
  await sleep(4300);
  const end = await shoot(box);
  assert.notEqual(first.hash, end.hash, '처음 모습과 끝 모습이 다르다(움직였다)');
  assert.equal((await shoot(box)).hash, end.hash, '끝난 뒤에는 마지막 모습에서 멈춘다');
  // 다시 재생하면 처음 모습(1.5초 동안 멈춰 있다)으로 돌아간다
  await clickButton('Play again');
  const again = await waitFor(async () => { const b = await imgBox(); return b && b.src !== box.src ? b : null; }, '새 그림으로 바뀜');
  const againShot = await shoot(again);
  if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, 'mindmap-play-first.png'), first.full); fs.writeFileSync(path.join(shots, 'mindmap-play-again.png'), againShot.full); }
  assert.equal(againShot.hash, first.hash, '다시 재생하면 처음부터 돈다');
  movingSvg = decodeURIComponent(again.src.replace(/^data:image\/svg\+xml;run=\d+;charset=utf-8,/, ''));
  assert.match(movingSvg, /^<svg[^>]* width="1280" height="720"/);
  assert.doesNotMatch(movingSvg, /<script/);
  if (shots) {
    fs.mkdirSync(shots, { recursive: true });
    fs.writeFileSync(path.join(shots, 'mindmap-play-first.png'), first.full);
    fs.writeFileSync(path.join(shots, 'mindmap-play-end.png'), end.full);
    fs.writeFileSync(path.join(shots, 'mindmap-moving.svg'), movingSvg);
  }
  await key('Escape');
  await waitFor(() => mmFrame(`document.getElementById('player').hidden`), '미리보기가 닫힘');
});

await step('움직이는 SVG 를 저장하면 미리보기와 같은 글의 파일이 내려온다(호스트가 저장 요청에 view 를 받을 때. 아니면 버튼이 꺼져 있다)', async () => {
  const caps = await main('METHODS.capabilities()');
  const disabled = () => mmFrame(`document.querySelector('#picked button[aria-label="Save the moving SVG"]').disabled`);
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
  assert.match(name, /장소 먼저/);
  assert.equal(saved.replace(/\n<!--[^\n]*-->/, ''), movingSvg, '저장한 파일은 미리보기와 같은 글이다(버전을 적은 주석 한 줄만 더 있다)');
  assert.match(saved, /<animateTransform /);
  assert.match(saved, /<rect class="aicsq-background" /, '처음에는 흰 배경이다');
  if (shots) fs.writeFileSync(path.join(shots, 'mindmap-moving-saved.svg'), saved);
  // 저장 버튼 옆의 투명 배경을 켜고 저장하면 배경 네모만 빠진 파일이 내려오고, 미리보기도 같은 글이다
  const checked = () => mmFrame(`document.querySelector('#picked .clear-bg input').checked`);
  assert.equal(await checked(), false, '투명 배경은 꺼진 채 시작한다');
  await clickAt(await pluginPoint(`document.querySelector('#picked .clear-bg input')`, '투명 배경 체크 상자'));
  await waitFor(checked, '투명 배경이 켜짐');
  await clickButton('Save the moving SVG');
  // 같은 이름이라 브라우저가 앞의 파일을 덮어쓸 수 있다. 글이 바뀐 파일을 기다린다
  const name2 = await waitFor(() => fs.readdirSync(downloads).find((f) => f.endsWith('.svg') && /장소 먼저/.test(f) && fs.statSync(path.join(downloads, f)).size > 0 && fs.readFileSync(path.join(downloads, f), 'utf8') !== saved), '내려받은 투명 배경의 움직이는 SVG');
  await sleep(300);
  const clear = fs.readFileSync(path.join(downloads, name2), 'utf8');
  assert.doesNotMatch(clear, /aicsq-background/, '투명으로 저장한 파일에는 배경 네모가 없다');
  assert.equal(clear, saved.replace(/\n<rect class="aicsq-background" [^\n]*\/>/, ''), '배경 네모 한 줄만 빠진다');
  await clickButton('Play');
  const pic = await waitFor(() => mmFrame(`(() => { const i = document.querySelector('#playerPic img'); return i && i.complete && i.naturalWidth ? { clear: i.classList.contains('clear'), bg: getComputedStyle(i).backgroundColor, src: i.getAttribute('src') } : null; })()`), '투명 배경의 미리보기');
  assert.equal(pic.clear, true);
  assert.equal(pic.bg, 'rgba(0, 0, 0, 0)', '미리보기 뒤에는 화면의 바탕이 비친다');
  assert.equal(decodeURIComponent(pic.src.replace(/^data:image\/svg\+xml;run=\d+;charset=utf-8,/, '')), clear.replace(/\n<!--[^\n]*-->/, ''), '미리보기는 투명으로 저장한 파일과 같은 글이다');
  await key('Escape');
  await waitFor(() => mmFrame(`document.getElementById('player').hidden`), '미리보기가 닫힘');
  // 다음 단계를 위해 끄고 둔다
  await clickAt(await pluginPoint(`document.querySelector('#picked .clear-bg input')`, '투명 배경 체크 상자'));
  await waitFor(async () => !(await checked()), '투명 배경이 꺼짐');
  if (shots) fs.writeFileSync(path.join(shots, 'mindmap-moving-clear.svg'), clear);
});

await step('사람이 AIC 화면의 언어를 한국어로 바꾸면 마인드맵 화면의 글도 한국어로 보인다', async () => {
  assert.equal(await mmFrame('document.documentElement.lang'), 'en');
  assert.equal(await mmFrame(`document.getElementById('fitBtn').title`), 'Fit to screen');
  await main(`api('/api/settings/language', { method: 'POST', body: JSON.stringify({ language: 'ko' }) }).then(() => true)`);
  // 호스트가 화면을 다시 열고, 새 화면이 capabilities() 의 language 를 읽는다
  await waitFor(() => mmFrame(`document.documentElement.lang === 'ko' && document.querySelectorAll('[data-node]').length > 0`), '한국어로 다시 열린 화면', 15000);
  const fixed = await mmFrame(`({ fit: document.getElementById('fitBtn').title, panel: document.getElementById('panelBtn').getAttribute('aria-label'), talk: document.querySelector('#talkBox h2').textContent, role: document.querySelectorAll('#talkBox select').length, share: document.getElementById('shareBtn').textContent, quick: document.getElementById('quickSaid').placeholder, help: document.querySelector('#helpBox p').textContent })`);
  assert.deepEqual(fixed, { fit: '전체 보기', panel: '옆 칸 열기', talk: '가리켜 말하기', role: 0, share: '선택과 말을 보내기', quick: '고른 곳에 대해 AI 에게 말하기', help: '노드나 연결선을 누르면 왼쪽 위에 도구가 나옵니다. Ctrl 이나 Shift 를 누른 채 누르면 여럿을 고릅니다.' });
  await clickAt(await nodePoint('n2'));
  await waitFor(() => mmFrame(`document.getElementById('picked').textContent.includes('오른쪽 가지') || document.getElementById('picked').textContent.includes('왼쪽 가지')`), '고른 노드의 설명이 한국어');
  const tools = await mmFrame(`[...document.querySelectorAll('#picked button')].map((b) => b.getAttribute('aria-label') || b.textContent)`);
  for (const name of ['이름 바꾸기', '+ 아래 노드', '+ 형제 노드', '연결', '지우기', '스티커 보기', 'AI 에게 말하기', '색 없음']) assert.ok(tools.includes(name), `${name}: ${JSON.stringify(tools)}`);
  // 노드의 이름은 사람이 적은 그대로다
  assert.match(await mmFrame(`document.querySelector('[data-node="n2"]').textContent`), /인물/);
  await key('Escape');
});

if (shots) {
  fs.mkdirSync(shots, { recursive: true });
  try { await clickAt(await nodePoint('n2')); } catch { /* 앞 단계가 실패했으면 고르지 않고 찍는다 */ }
  await sleep(300);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, 'mindmap-host.png'), Buffer.from(shot.data, 'base64'));
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await sleep(400);
  const dark = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, 'mindmap-host-dark.png'), Buffer.from(dark.data, 'base64'));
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
