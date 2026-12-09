// 실제 코어와 실제 호스트 화면으로 트리 화면의 녹화와 재생 순서를 눌러 본다(032 39절). 이름을 한 번, 두 번 누르는 것도 본다(0.5.0). 스티커 접기를
// 호스트의 보기 상태로 두어 화면을 다시 읽어도 남는지도 본다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-tree/check/core.check.mjs
// 마인드맵의 check/core.check.mjs 와 같은 틀이다. 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다.
// 포트는 AIC_PORT, 기본 4497). AI 의 조작과 read_selection 은 코어의 Engine 과 Generations 를 직접 부른다. 사람의 일은 화면을 누르고 글자를 쳐서 한다.
// Edge 나 Chrome 이 필요하다(AIC_BROWSER). 화면 사진을 남기려면 AIC_SHOTS 에 폴더를 적는다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, PluginRunner, pluginSnapshot, Reads } from '../../core/src/index.ts';
import { startCoreServer } from '../../core/src/host/server.ts';
import { Generations } from '../../core/src/generation/generation.ts';
import '../src/load.ts';

/** 브라우저가 찍은 PNG(8비트 RGB 나 RGBA, 줄 엇갈림 없음)의 픽셀. 화면의 한 부분을 견줄 때 쓴다(마인드맵의 것과 같다). */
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
const PORT = Number(process.env.AIC_PORT ?? 4497);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-tree-core-'));
const downloads = path.join(tmp, 'downloads');
fs.mkdirSync(downloads);
const shots = process.env.AIC_SHOTS ?? null;
const keep = (name, data) => {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  fs.writeFileSync(path.join(shots, name), data);
};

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
const made = await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: '트리 확인', plugin: 'aic.tree' });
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
/** 사람이 보는 상태의 논리 입력. 저장한 파일을 논리의 renderOutput 과 견줄 때 쓴다. */
const humanSnapshot = () => storage.transaction(doc, async (tx) => pluginSnapshot(await engine.history.view(tx, HUMAN_ID)));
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
const trFrame = (expr) => inFrame((f) => /\/plugin\/aic\.tree\/ui\//.test(f.url), expr);
const framePos = () => main(`(() => { const b = document.getElementById('view').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
const mouse = (type, p) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
async function clickAt(q) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, buttons: 0 }); await mouse('mousePressed', q); await mouse('mouseReleased', q); await sleep(100); }
async function pluginPoint(selectorExpr, what) {
  const b = await waitFor(() => trFrame(`(() => { const b = ${selectorExpr}; if (!b || b.disabled) return null; b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); if (!r.width) return null; return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`), what);
  const f = await framePos();
  return { x: f.x + b.x, y: f.y + b.y };
}
const findButton = (scope, label) => `[...${scope}.querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(label)} || x.getAttribute('aria-label') === ${JSON.stringify(label)})`;
const clickButton = async (label) => clickAt(await pluginPoint(findButton('document', label), `${label} 버튼`));
/** 노드 줄 안의 버튼. 줄의 도구는 가리킬 때 보이지만 누르기 전에 마우스를 그 자리로 옮기므로 그대로 누른다. */
const clickRowButton = async (id, label) => clickAt(await pluginPoint(findButton(`document.querySelector('[data-node="${id}"]')`, label), `${id} 줄의 ${label}`));
/** 사람처럼 한 자리를 두 번 누른다(clickCount 1, 2). 첫 click 이 화면을 다시 그리고 줄을 내려도 둘째 누르기는 같은 자리에 떨어진다. */
async function doubleClickAt(q) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, buttons: 0 });
  for (const clickCount of [1, 2]) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: q.x, y: q.y, button: 'left', buttons: 1, clickCount });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: q.x, y: q.y, button: 'left', buttons: 0, clickCount });
    await sleep(60);
  }
  await sleep(150);
}
const KEYS = { Enter: 13, Escape: 27 };
async function key(k) {
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: KEYS[k], nativeVirtualKeyCode: KEYS[k] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: KEYS[k], nativeVirtualKeyCode: KEYS[k] });
  await sleep(150);
}
async function typeInto(aria, text) {
  await clickAt(await pluginPoint(`document.querySelector('[aria-label=${JSON.stringify(aria)}]')`, `${aria} 칸`));
  await send('Input.insertText', { text });
}
const drawnRev = () => main('drawnRev');
const waitDrawn = async (rev) => waitFor(async () => (await drawnRev()) === rev && (await main(`renderedRevs.has(${JSON.stringify(rev)})`)), `화면이 ${rev} 를 그림`, 15000);
const drawnNodes = () => trFrame(`[...document.querySelectorAll('.row[data-node]')].map((e) => e.getAttribute('data-node'))`);
/** 화면 전체를 찍고 (x, y, w, h) 부분의 픽셀만 꺼내 해시를 낸다. 부분만 잘라 찍으면 그 뒤 브라우저가 누르기를 받지 않는다(마인드맵에서 확인). */
async function shoot(x, y, w, h) {
  const raw = Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
  const png = screenPixels(raw);
  const [x0, y0, cw, ch] = [Math.round(x), Math.round(y), Math.floor(w), Math.floor(h)];
  const n = png.channels;
  const out = Buffer.alloc(cw * ch * n);
  for (let yy = 0; yy < ch; yy += 1) png.pixels.copy(out, yy * cw * n, ((y0 + yy) * png.width + x0) * n, ((y0 + yy) * png.width + x0 + cw) * n);
  return { hash: createHash('sha256').update(out).digest('hex'), full: raw };
}

/** 한 화면 사진 안에서 같은 높이의 두 부분(왼쪽 끝 xa, xb)의 다른 픽셀 수. */
function differ(raw, xa, xb, w, h) {
  const png = screenPixels(raw);
  const n = png.channels;
  let count = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const a = (y * png.width + xa + x) * n;
      const b = (y * png.width + xb + x) * n;
      if (png.pixels[a] !== png.pixels[b] || png.pixels[a + 1] !== png.pixels[b + 1] || png.pixels[a + 2] !== png.pixels[b + 2]) count += 1;
    }
  }
  return count;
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

await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });

await step('빈 화면에서 사람이 루트와 노드를 적으면 실제 코어가 저장하고, AI 가 더한 노드와 함께 화면이 그린다', async () => {
  await clickButton('Add root');
  await typeInto('Root', '첫 공개 준비');
  await key('Enter');
  const root = await waitFor(() => nodeTitled('첫 공개 준비'), '루트');
  assert.deepEqual([root.id, root.parent], ['n1', null]);
  await waitDrawn(await latest());
  await clickRowButton('n1', '+ Node');
  await typeInto('New node name', '설치 파일');
  await key('Enter');
  const n2 = await waitFor(() => nodeTitled('설치 파일'), '설치 파일');
  assert.deepEqual([n2.id, n2.parent], ['n2', 'n1']);
  await waitDrawn(await latest());
  const r = await aiApply([
    { op: 'node.add', as: '$a', input: { parent: 'n2', title: '서명' } },
    { op: 'node.add', as: '$b', input: { parent: 'n1', title: '알리기' } },
    { op: 'node.add', input: { parent: '$b', title: '블로그' } },
    { op: 'node.add', input: { parent: '$b', title: '메일' } },
  ]);
  assert.deepEqual([r.ids.$a, r.ids.$b], ['n3', 'n4']);
  await waitDrawn(await latest());
  await clickButton('Expand all nodes');
  await waitFor(async () => (await drawnNodes()).length === 6, '여섯 노드가 모두 그려짐');
  // AI 가 더한 줄의 새로 생김 표시는 바탕을 칠하지 않고 --add 색(보라) 테두리를 두른다(rawdev 2026-12-08). 왼쪽은 줄의 3px 왼쪽 선이다
  const added = await trFrame(`(() => {
    const hex = getComputedStyle(document.documentElement).getPropertyValue('--add').trim();
    const add = 'rgb(' + [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ') + ')';
    const r = document.querySelector('.row[data-node="n3"]');
    const s = getComputedStyle(r);
    return { add, cls: r.className, bg: s.backgroundColor, left: s.borderLeftColor, shadow: s.boxShadow };
  })()`);
  assert.match(added.cls, /\bm-add\b/, added.cls);
  assert.equal(added.bg, 'rgba(0, 0, 0, 0)', '새로 생긴 줄은 바탕을 칠하지 않는다');
  assert.equal(added.left, added.add);
  assert.equal(added.shadow, `${added.add} 0px 2px 0px 0px inset, ${added.add} -2px 0px 0px 0px inset, ${added.add} 0px -2px 0px 0px inset`);
  keep('tree-1-nodes.png', Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
});

await step('이름을 한 번 누르면 고르고, 두 번 누르면 고른 것은 누르기 전으로 돌아가고 그 노드의 이름 칸만 열린다(말할 칸이 떠 줄이 내려가도)', async () => {
  const rows = () => trFrame(`(() => ({
    picked: [...document.querySelectorAll('.row.picked')].map((e) => e.getAttribute('data-node')),
    renaming: [...document.querySelectorAll('.row[data-node] .inline input')].map((i) => [i.closest('.row').getAttribute('data-node'), i.value]),
    talk: !document.getElementById('quickTalk').hidden,
    top: document.querySelector('.row[data-node="n4"]').getBoundingClientRect().top,
  }))()`);
  const titleOf = (id) => pluginPoint(`document.querySelector('.row[data-node="${id}"] .title')`, `${id} 의 이름`);
  const before = await rows();
  assert.deepEqual([before.picked, before.renaming, before.talk], [[], [], false]);
  // 한 번 누르기는 고르기다. 말할 칸이 뜨며 줄이 내려간다
  await clickAt(await titleOf('n4'));
  const one = await waitFor(async () => { const r = await rows(); return r.picked.length ? r : null; }, 'n4 를 고름');
  assert.deepEqual([one.picked, one.renaming, one.talk], [['n4'], [], true], JSON.stringify(one));
  results.push(`알림: 말할 칸이 뜨며 n4 줄이 ${Math.round(one.top - before.top)}px 내려갔다`);
  await key('Escape');
  await waitFor(async () => (await rows()).picked.length === 0, 'Esc 로 고른 것을 비움');
  // 두 번 누르기는 이름 바꾸기다. 첫 click 이 고르며 줄이 내려가도 그 노드의 이름 칸이 열리고, 고른 것은 비어 있던 대로다
  await doubleClickAt(await titleOf('n4'));
  const two = await rows();
  assert.deepEqual([two.picked, two.renaming, two.talk], [[], [['n4', '알리기']], false], JSON.stringify(two));
  await key('Escape');
  await waitFor(async () => (await rows()).renaming.length === 0, 'Esc 로 이름 칸을 닫음');
  // 다른 노드를 고른 채 두 번 눌러도 고른 것은 그대로다
  await clickAt(await titleOf('n2'));
  await waitFor(async () => (await rows()).picked.join() === 'n2', 'n2 를 고름');
  await doubleClickAt(await titleOf('n3'));
  const three = await rows();
  assert.deepEqual([three.picked, three.renaming], [['n2'], [['n3', '서명']]], JSON.stringify(three));
  await key('Escape');
  await waitFor(async () => (await rows()).renaming.length === 0, 'Esc 로 이름 칸을 닫음');
  await clickAt(await titleOf('n2'));
  await waitFor(async () => { const r = await rows(); return r.picked.length === 0 && !r.talk; }, '고른 것을 다시 누르면 풀림');
});

await step('모두 접고 녹화를 켜 펴기, [Focus here], 펴기, 접기, [Show all] 을 한 뒤 끝내면 코어에 녹화가 남고, 그 녹화가 고른 것이 되어 말한 것을 read_selection 이 읽는다', async () => {
  await clickButton('Collapse all nodes');
  await waitFor(async () => (await drawnNodes()).join() === 'n1,n2,n4', '뿌리 아래 첫 단계만 보임');
  await clickButton('Record what you unfold and fold');
  await waitFor(() => trFrame(`!!document.querySelector('.rec-note')`), '녹화 중 표시');
  keep('tree-2-recording.png', Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  await sleep(300);
  await clickRowButton('n2', 'Expand');
  await waitFor(async () => (await drawnNodes()).includes('n3'), 'n2 를 폄');
  await sleep(500);
  await clickRowButton('n2', 'Focus here');
  await sleep(500);
  await clickRowButton('n4', 'Expand');
  await waitFor(async () => (await drawnNodes()).includes('n5'), 'n4 를 폄');
  await sleep(500);
  await clickRowButton('n2', 'Collapse');
  await waitFor(async () => !(await drawnNodes()).includes('n3'), 'n2 를 접음');
  await sleep(400);
  await clickButton('Show all');
  await sleep(300);
  await clickButton('Stop recording');
  const rec = await waitFor(async () => (await screen()).recordings?.[0], '코어에 남은 녹화');
  await waitDrawn(await latest());
  assert.equal(rec.id, 'rec1');
  assert.deepEqual(rec.recording.start, { folded: ['n2', 'n4'], view: 'all' });
  const did = rec.recording.events.map((e) => `${e.do}${e.node ? ` ${e.node}` : ''}`);
  assert.deepEqual(did, ['unfold n2', 'view', 'unfold n4', 'fold n2', 'view'], JSON.stringify(did));
  const ats = rec.recording.events.map((e) => e.at);
  assert.ok(ats.every((a, i) => i === 0 || a >= ats[i - 1]) && ats.at(-1) > 1500 && ats.at(-1) < 20000, JSON.stringify(ats));
  // [Focus here] 는 n2 와 그때 보이던 n3 의 네모다(멈춘 SVG 와 같은 좌표)
  assert.deepEqual(rec.recording.events[1].box, { x: 52, y: 74, w: 80.2, h: 72 });
  // 끝낸 녹화가 고른 것이 되어 위쪽에 말할 칸이 뜬다
  await waitFor(() => trFrame(`!document.getElementById('quickTalk').hidden`), '말할 칸이 뜸');
  assert.equal(await trFrame(`document.getElementById('quickCount').textContent`), 'Recording (rec1) Recording 1');
  assert.match(await trFrame(`document.querySelector('[data-playback]').textContent`), /Recording \(rec1\) Recording 1/);
  keep('tree-3-recorded.png', Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  await clickAt(await pluginPoint(`document.getElementById('quickSaid')`, '위쪽 말할 칸'));
  await send('Input.insertText', { text: '부드럽게 이어지게 다듬어 줘' });
  await key('Enter');
  const sel = await waitFor(async () => { const s = await currentSelection(); return s && s.said === '부드럽게 이어지게 다듬어 줘' ? s : null; }, '코어에 보관된 선택');
  assert.deepEqual(sel.records, ['rec1']);
  const text = await readSelection();
  assert.match(text, /Selected recordings \(1\)/);
  assert.match(text, /at [\d.]+s unfold n2 \(설치 파일\)\n {2}at [\d.]+s view box x 52, y 74, w 80\.2, h 72 \(whole nodes inside: n2 \(설치 파일\), n3 \(서명\)\)\n {2}at [\d.]+s unfold n4 \(알리기\)\n {2}at [\d.]+s fold n2 \(설치 파일\)\n {2}at [\d.]+s view box [^\n]*\(everything shown at that moment is inside\)/);
  assert.match(text, /부드럽게 이어지게 다듬어 줘/);
});

await step('AI 가 그 녹화로 재생 순서를 쓰고, 사람이 [Make a playback sequence as it is] 를 누르면 녹화 그대로의 재생 순서가 하나 더 생긴다', async () => {
  const r = await aiApply([{
    op: 'sequence.add',
    as: '$sq',
    input: {
      name: '설치 먼저',
      start: { folded: ['n2', 'n4'], view: 'all' },
      steps: [
        { do: 'wait', seconds: 1.5 },
        { do: 'view', target: { node: 'n2' }, seconds: 0.8 },
        { do: 'unfold', node: 'n2', together: true },
        { do: 'wait', seconds: 0.5 },
        { do: 'view', target: 'all', seconds: 0.8 },
        { do: 'unfold', node: 'n4', together: true },
      ],
    },
  }]);
  assert.equal(r.ids.$sq, 'sq1');
  assert.match(r.summary, /Wrote playback sequence \(sq1\) "설치 먼저": 6 steps, 3\.6 s, plays once\./);
  await waitDrawn(await latest());
  await clickButton('Make a playback sequence as it is');
  const made2 = await waitFor(async () => (await screen()).sequences.find((x) => x.id === 'sq2'), '그대로 만든 재생 순서');
  assert.deepEqual(made2.play.steps.map((x) => x.do).filter((x) => x !== 'wait'), ['unfold', 'view', 'unfold', 'fold', 'view']);
  await waitDrawn(await latest());
  await waitFor(async () => /Playback sequence \(sq2\) Sequence 2/.test(await trFrame(`document.querySelector('.play-row.on')?.textContent ?? ''`)), '그대로 만든 재생 순서가 골라짐');
  assert.equal(await trFrame(`document.querySelectorAll('[data-playback] [data-step]').length`), made2.play.steps.length);
});

let movingSvg = null;
await step('AI 가 쓴 재생 순서를 [Play] 하면 실제 브라우저의 <img> 안에서 처음 모습에서 끝 모습으로 움직이고, 끝나면 멈추며, 다시 재생하면 처음부터 돈다', async () => {
  await clickAt(await pluginPoint(`[...document.querySelectorAll('.play-name')].find((b) => b.textContent.includes('(sq1)'))`, '목록의 sq1'));
  await waitFor(async () => /Playback sequence \(sq1\) 설치 먼저/.test(await trFrame(`document.querySelector('.play-row.on')?.textContent ?? ''`)), 'sq1 을 고름');
  assert.deepEqual(await trFrame(`[...document.querySelectorAll('[data-playback] [data-step] .step-text')].map((e) => e.textContent)`), ['1. Wait', '2. Show 설치 파일 and below', '3. Unfold 설치 파일 (with the step before)', '4. Wait', '5. Show everything', '6. Unfold 알리기 (with the step before)']);
  const imgBox = () => trFrame(`(() => { const i = document.querySelector('#playerPic img'); if (!i || !i.complete || !i.naturalWidth) return null; const b = i.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, nw: i.naturalWidth, nh: i.naturalHeight, src: i.getAttribute('src') }; })()`);
  const shootImg = async (b) => { const f = await framePos(); return shoot(f.x + b.x, f.y + b.y, b.w, b.h); };
  await clickButton('Play');
  const box = await waitFor(imgBox, '미리보기 그림이 읽힘');
  assert.deepEqual([box.nw, box.nh], [1280, 720]);
  const first = await shootImg(box);
  await sleep(4300);
  const end = await shootImg(box);
  assert.notEqual(first.hash, end.hash, '처음 모습과 끝 모습이 다르다(움직였다)');
  assert.equal((await shootImg(box)).hash, end.hash, '끝난 뒤에는 마지막 모습에서 멈춘다');
  await clickButton('Play again');
  const again = await waitFor(async () => { const b = await imgBox(); return b && b.src !== box.src ? b : null; }, '새 그림으로 바뀜');
  assert.equal((await shootImg(again)).hash, first.hash, '다시 재생하면 처음부터 돈다');
  movingSvg = decodeURIComponent(again.src.replace(/^data:image\/svg\+xml;run=\d+;charset=utf-8,/, ''));
  assert.match(movingSvg, /^<svg[^>]* width="1280" height="720"/);
  assert.doesNotMatch(movingSvg, /<script/);
  keep('tree-4-play-first.png', first.full);
  keep('tree-5-play-end.png', end.full);
  await clickButton('Close');
  await waitFor(() => trFrame(`document.getElementById('player').hidden`), '미리보기가 닫힘');
});

let savedSvg = null;
await step('움직이는 SVG 를 저장하면 호스트가 view 를 넘겨 논리의 renderOutput 과 같은 파일이 내려오고, 이름에 재생 순서의 이름이 들어간다', async () => {
  const caps = await main('METHODS.capabilities()');
  assert.equal(caps.outputView, true, '이 코어는 저장 요청에 view 를 받는다고 밝힌다');
  assert.ok(caps.output.includes('svg'), JSON.stringify(caps.output));
  const before = new Set(fs.readdirSync(downloads));
  await clickButton('Save the moving SVG');
  const name = await waitFor(() => fs.readdirSync(downloads).find((f) => !before.has(f) && f.endsWith('.svg') && fs.statSync(path.join(downloads, f)).size > 0), '내려받은 움직이는 SVG', 15000);
  await sleep(300);
  savedSvg = fs.readFileSync(path.join(downloads, name), 'utf8');
  assert.match(name, /설치 먼저/);
  assert.equal(name, '첫 공개 준비-설치 먼저.svg');
  // 코어가 보관한 바이트와 같다
  const outputs = await storage.transaction(doc, (tx) => tx.outputs());
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${outputs.at(-1).id}/file`, { headers: { authorization: `Bearer ${humanKey}` } });
  assert.equal(savedSvg, await res.text(), '내려받은 바이트와 보관한 바이트가 같다');
  // 논리의 renderOutput(view 의 sequence)과 같은 글이다. 버전과 revision 을 적은 주석의 revision 을 그대로 준다
  const rev = /; revision (h\d+); sequence sq1 -->/.exec(savedSvg)?.[1];
  assert.ok(rev, '주석에 revision 이 있다');
  const out = runner.call(plugin, 'renderOutput', [await humanSnapshot(), { format: 'svg', revision: rev, view: { sequence: 'sq1' } }]);
  assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
  assert.equal(savedSvg, out.content);
  assert.equal(out.fileName, name);
  assert.equal(savedSvg.replace(/\n<!--[^\n]*-->/, ''), movingSvg, '미리보기와 같은 글이다(주석 한 줄만 더 있다)');
  assert.match(savedSvg, /<animateTransform /);
  keep('tree-moving-saved.svg', savedSvg);
});

await step('스티커가 10개보다 많은 노드를 "메모 N개" 로 펼치면 호스트가 이 화면의 보기 상태로 두어, 호스트 화면을 다시 읽어도 펼친 채다(rawdev 2026-12-09)', async () => {
  const caps = await main('METHODS.capabilities()');
  assert.equal(caps.viewState, true, '호스트가 보기 상태를 안다고 밝힌다');
  const steps = [];
  for (let i = 0; i < 11; i += 1) steps.push({ op: 'core.memo.add', as: `$k${i}`, input: { text: `알림 메모 ${i + 1}` } }, { op: 'sticker.add', input: { memo: `$k${i}`, node: 'n4' } });
  await aiApply(steps);
  await waitDrawn(await latest());
  // n4 줄의 "메모 N개" 와 n4 에 붙은 스티커 수(아래 노드의 것은 빼고)
  const fold = () => trFrame(`(() => {
    const b = document.querySelector('.row[data-node="n4"] .memo-count');
    const li = document.querySelector('[data-li="n4"]');
    return b && li ? { expanded: b.getAttribute('aria-expanded'), cards: li.querySelectorAll(':scope > .stickers [data-sticker]').length } : null;
  })()`);
  const start = await waitFor(fold, 'n4 의 메모 N개');
  assert.deepEqual(start, { expanded: 'false', cards: 0 }, '스티커가 11개인 노드는 감춘 채 시작한다');
  const screenKey = await main('frameScreen');
  assert.deepEqual([screenKey.plugin, screenKey.doc], ['aic.tree', doc]);
  const viewKey = `aic.viewState/aic.tree/${encodeURIComponent(doc)}/${encodeURIComponent(screenKey.instance)}`;
  assert.equal(await main(`localStorage.getItem(${JSON.stringify(viewKey)})`), null, '고르기 전에는 두지 않는다');
  await clickAt(await pluginPoint(`document.querySelector('.row[data-node="n4"] .memo-count')`, 'n4 의 메모 N개'));
  await waitFor(async () => (await fold())?.cards === 11, 'n4 의 스티커가 펼쳐짐');
  assert.deepEqual(JSON.parse(await waitFor(() => main(`localStorage.getItem(${JSON.stringify(viewKey)})`), '호스트가 둔 보기 상태')), { s: ['n4'] });
  // 플러그인 화면은 sandbox 라 스스로는 localStorage 를 쓰지 못한다
  assert.equal(await trFrame(`(() => { try { localStorage.length; return 'usable'; } catch { return 'blocked'; } })()`), 'blocked');
  // 호스트 화면을 다시 읽는다. 같은 작업과 화면이 다시 열리고, 처음 그림부터 펼친 채다
  await send('Page.reload');
  await waitFor(async () => (await main('typeof drawnRev === "string" && drawnRev')) === (await latest()), '다시 읽은 화면이 그림', 20000);
  assert.deepEqual(await fold(), { expanded: 'true', cards: 11 }, '다시 열어도 펼친 채다');
  keep('tree-9-fold-kept.png', Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  // 다시 접으면 기본과 같아져 지운다
  await clickAt(await pluginPoint(`document.querySelector('.row[data-node="n4"] .memo-count')`, 'n4 의 메모 N개'));
  await waitFor(async () => (await fold())?.cards === 0, 'n4 의 스티커가 감춰짐');
  await waitFor(async () => (await main(`localStorage.getItem(${JSON.stringify(viewKey)})`)) === null, '기본과 같아져 지움');
});

await step('호스트 언어를 한국어로 바꾸면 녹화 아이콘과 재생 아이콘의 이름이 한국어로 보인다', async () => {
  assert.equal(await trFrame('document.documentElement.lang'), 'en');
  await main(`api('/api/settings/language', { method: 'POST', body: JSON.stringify({ language: 'ko' }) }).then(() => true)`);
  await waitFor(() => trFrame(`document.documentElement.lang === 'ko' && document.querySelectorAll('.row[data-node]').length > 0`), '한국어로 다시 열린 화면', 15000);
  const names = await trFrame(`[...document.querySelectorAll('.toolbar button')].map((b) => b.getAttribute('aria-label'))`);
  assert.ok(names.includes('펴고 접는 것을 녹화'), JSON.stringify(names));
  assert.ok(names.includes('재생'), JSON.stringify(names));
  keep('tree-6-ko.png', Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
});

await step('저장한 SVG 를 보통 페이지의 <img> 로 열면 저절로 움직이고, 끝에는 움직임을 뺀 마지막 모습과 같은 그림에서 멈춘다', async () => {
  assert.ok(savedSvg, '앞 단계에서 저장한 SVG');
  // 움직이는 요소를 모두 빼면 속성의 기본 값, 곧 마지막 모습만 남는다(공통 모듈이 그렇게 적는다)
  const still = savedSvg.replace(/<(?:animate|animateTransform|set)\b[^>]*\/>/g, '');
  assert.ok(still.length < savedSvg.length && !/<animate|<set /.test(still));
  await send('Page.navigate', { url: 'about:blank' });
  await sleep(300);
  const url = (svg) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await main(`(() => {
    document.body.style.margin = '0';
    document.body.style.background = '#ffffff';
    for (const [id, src, left] of [['moving', ${JSON.stringify(url(savedSvg))}, 0], ['still', ${JSON.stringify(url(still))}, 680]]) {
      const i = document.createElement('img');
      i.id = id; i.src = src; i.width = 640; i.height = 360;
      i.style.position = 'absolute'; i.style.left = left + 'px'; i.style.top = '0px';
      document.body.append(i);
    }
    return true;
  })()`);
  await waitFor(() => main(`[...document.images].every((i) => i.complete && i.naturalWidth === 1280)`), '두 그림이 읽힘');
  const first = await shoot(0, 0, 640, 360);
  const stillShot = await shoot(680, 0, 640, 360);
  assert.notEqual(first.hash, stillShot.hash, '처음 모습은 마지막 모습과 다르다');
  await sleep(4300);
  const end = await shoot(0, 0, 640, 360);
  keep('tree-7-plain-page-first.png', first.full);
  keep('tree-8-plain-page-end.png', end.full);
  assert.notEqual(end.hash, first.hash, '움직였다');
  // 움직이는 그림은 변환을 거쳐 그려져 글자의 가장자리 몇 픽셀이 다르게 섞일 수 있다(처음 실행에서 230400 개 가운데 78개).
  // 그래서 같은 해시가 아니라, 처음에는 많이 다르고 끝에는 0.2% 안으로만 다른지를 본다
  const atStart = differ(first.full, 0, 680, 640, 360);
  const atEnd = differ(end.full, 0, 680, 640, 360);
  assert.ok(atStart > 2000, `처음 모습은 마지막 모습과 많이 다르다(다른 픽셀 ${atStart}개)`);
  assert.ok(atEnd < 640 * 360 * 0.002, `끝에는 마지막 모습과 같은 그림에서 멈춘다(다른 픽셀 ${atEnd}개)`);
  assert.equal((await shoot(0, 0, 640, 360)).hash, end.hash, '끝난 뒤에는 더 움직이지 않는다');
  results.push(`알림: 보통 페이지에서 마지막 모습과 다른 픽셀 처음 ${atStart}개, 끝 ${atEnd}개(전체 ${640 * 360}개). 끝 화면과 움직임을 뺀 그림의 해시 같음: ${end.hash === stillShot.hash}`);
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
