// 실제 코어와 실제 호스트 화면으로 카메라 화면을 눌러 본다. 휴대폰 크기의 창에서 사진 찍기(호스트의 pickFile 과 파일 고르는 창)로 사진을 더하고,
// 그림이 아닌 파일을 거르고, 사진을 골라 AI 에게 보내고(read_selection), AI 가 붙인 말을 보이고, 물어본 뒤 지우고, read_image, read_content,
// 저장한 HTML 로 출력을 보고, 컴퓨터 크기의 창과 한국어 화면을 본다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-camera/check/core.check.mjs
// 노트의 check/core.check.mjs 와 같은 틀이다. 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다.
// 포트는 AIC_PORT, 기본 4617, 한국어 화면은 그 다음다음 포트). 임시 폴더는 AIC_CHECK_TMP 아래(기본은 운영체제의 임시 폴더)에 만들고 끝나면 지운다.
// AI 의 조작과 read_selection 은 코어의 Engine 과 Generations 를 직접 부른다. 사람의 일은 화면을 누르고 글자를 쳐서 한다.
// Edge 나 Chrome 이 필요하다(AIC_BROWSER). AIC_SHOTS 에 폴더를 주면 화면을 찍어 둔다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, PluginRunner, Reads } from '../../core/src/index.ts';
import { startCoreServer } from '../../core/src/host/server.ts';
import { Generations } from '../../core/src/generation/generation.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { encodePng } from '../../../tests/fixtures/image-encode.ts';
import { decodePng } from '../../../tests/fixtures/png-decode.ts';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.AIC_PORT ?? 4617);
const DEBUG = PORT + 1;
const shots = process.env.AIC_SHOTS ?? null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(process.env.AIC_CHECK_TMP ?? os.tmpdir(), 'aic-camera-core-'));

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
await auth.issue(AI_ID);
const engine = new Engine(storage, runner, plugins);
const reads = new Reads(engine);
const generations = new Generations(engine, reads);
const screens = new ConceptScreens(engine, reads);
const made = await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: 'Camera check', plugin: 'aic.camera' });
const doc = made.documentId;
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
const server = await startCoreServer({ engine, auth, plugins, port: PORT, language: 'en' });

// 사람이 고를 파일들: 사진 대신 쓰는 PNG 둘(빨강 가로, 파랑 세로)과 그림이 아닌 글 파일
const redPath = path.join(tmp, 'IMG_0001.png');
const bluePath = path.join(tmp, 'IMG_0002.png');
const textPath = path.join(tmp, 'notes.txt');
fs.writeFileSync(redPath, encodePng(400, 300, { color: [220, 30, 30, 255] }));
fs.writeFileSync(bluePath, encodePng(300, 400, { color: [30, 60, 220, 255] }));
fs.writeFileSync(textPath, 'not a picture\n');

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
  // 검사의 코어는 사용 통계를 두지 않아 AIC 화면이 읽는 /api/usage-stats 가 404 다. 플러그인과 상관없다(노트의 check 와 같다)
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon|\/api\/usage-stats$/.test(m.params.entry.url ?? '')) problems.push(`${m.params.entry.text}${m.params.entry.url ? ` (${m.params.entry.url})` : ''}`);
};
await send('Runtime.enable');
await send('Page.enable');
await send('Log.enable');
await send('Page.setInterceptFileChooserDialog', { enabled: true });
await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
const PHONE = { width: 375, height: 812, deviceScaleFactor: 2, mobile: true };
const PC = { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false };
await send('Emulation.setDeviceMetricsOverride', PHONE);

async function waitFor(fn, what, ms = 10000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(100);
  }
  let seen = '';
  try { seen = JSON.stringify(await fn()); } catch {}
  throw new Error(`기다리다 끝남: ${what}${last ? ` (${last.message})` : ''}${seen ? `, 마지막 값 ${seen}` : ''}`);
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
const frame = (expr) => inFrame((f) => /\/plugin\/aic\.camera\/ui\//.test(f.url), expr);
const framePos = () => main(`(() => { const b = document.getElementById('view').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
async function clickAt(q) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, button: 'none', buttons: 0, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: q.x, y: q.y, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: q.x, y: q.y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(200);
}
/** 화면 안의 요소 하나의 가운데(호스트 문서의 좌표). expr 은 요소를 돌려주는 식이다. */
async function pluginPoint(expr, what) {
  const b = await waitFor(() => frame(`(() => { const b = ${expr}; if (!b || b.disabled || b.hidden) return null; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return r.width > 0 || r.height > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`), what);
  const f = await framePos();
  return { x: f.x + b.x, y: f.y + b.y };
}
const clickEl = async (expr, what) => clickAt(await pluginPoint(expr, what));
const mk = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
const textOf = (sel) => frame(`${mk(sel)}?.textContent ?? null`);
const countOf = (sel) => frame(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
async function key(k, code) {
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
  await sleep(200);
}
const typeText = async (text) => { await send('Input.insertText', { text }); await sleep(150); };
async function chooseFile(file, before) {
  const c = await waitFor(() => choosers.length > before && choosers.at(-1), '파일 고르기 창');
  await send('DOM.setFileInputFiles', { files: [file], backendNodeId: c.backendNodeId }, c.sessionId);
}
/** [Take photo] 를 누르고 고르는 창에서 file 을 고른다. */
async function take(file, album = false) {
  const before = choosers.length;
  await clickEl(mk(album ? '#albumBtn' : '#takeBtn'), album ? '사진첩 버튼' : 'Take photo 버튼');
  if (album) {
    await waitFor(() => choosers.length > before, '파일 고르기 창');
    // 사진첩 버튼은 카메라를 열지 않고 고르는 창을 연다
    assert.equal(await main(`document.querySelector('input[data-pick-file]')?.getAttribute('capture') ?? 'none'`), 'none');
  }
  await chooseFile(file, before);
}
const drawnRev = () => main('drawnRev');
const waitDrawn = async (rev) => waitFor(async () => (await drawnRev()) === rev && (await main(`renderedRevs.has(${JSON.stringify(rev)})`)), `화면이 ${rev} 를 그림`, 15000);
/** 고른 사진(화면 차례). 확인용 세계(isolated world)에서는 화면의 전역 값이 보이지 않아 DOM 으로 읽는다. */
const picked = () => frame(`[...document.querySelectorAll('.tile.picked')].map((t) => t.dataset.photo)`);
const columns = () => frame(`getComputedStyle(document.getElementById('grid')).gridTemplateColumns.split(' ').length`);
async function shot(name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `camera-${name}.png`), Buffer.from(r.data, 'base64'));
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

try {
  await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });
  await waitDrawn(await latest());

  await step('빈 화면(휴대폰 크기): 비었다는 글과 큰 Take photo 버튼이 보인다', async () => {
    const empty = await waitFor(() => frame(`(() => { const e = document.getElementById('empty'); return e.hidden ? null : e.textContent; })()`), '빈 글');
    assert.equal(empty, 'No photos yet. Press Take photo. On a phone it opens the camera.');
    const b = await frame(`(() => { const b = document.getElementById('takeBtn'); const r = b.getBoundingClientRect(); return { hidden: b.hidden, w: Math.round(r.width), h: Math.round(r.height), text: b.textContent.trim(), page: innerWidth, take: Math.round(document.getElementById('take').getBoundingClientRect().width) }; })()`);
    assert.equal(b.hidden, false);
    assert.equal(b.text, 'Take photo');
    // 옆에 사진첩 버튼(54px)과 사이 10px 가 있다
    assert.ok(b.h >= 50 && b.w >= Math.min(420, b.page - 20) - 64 - 1, JSON.stringify(b));
    assert.equal(await frame(`document.getElementById('albumBtn').hidden`), false);
    await shot('empty-phone');
  });

  await step('사진 찍기: 호스트가 고르는 창을 열고(그림만 거름), 고른 그림이 사진 ph1 이 되며 바로 골라진다', async () => {
    const before = choosers.length;
    await clickEl(mk('#takeBtn'), 'Take photo 버튼');
    const c = await waitFor(() => choosers.length > before && choosers.at(-1), '파일 고르기 창');
    const accept = await main(`document.querySelector('input[data-pick-file]')?.accept ?? null`);
    assert.equal(accept, 'image/*');
    // 사진 찍기는 휴대폰에서 카메라를 바로 연다(rawdev 2026-12-21)
    assert.equal(await main(`document.querySelector('input[data-pick-file]')?.getAttribute('capture') ?? null`), 'environment');
    await send('DOM.setFileInputFiles', { files: [redPath], backendNodeId: c.backendNodeId }, c.sessionId);
    const s = await waitFor(async () => { const b = await screen(); return b.photos.length === 1 ? b : null; }, '사진 record', 15000);
    assert.equal(s.photos[0].id, 'ph1');
    assert.match(s.photos[0].added, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.deepEqual([s.files[s.photos[0].file].width, s.files[s.photos[0].file].height], [400, 300]);
    await waitDrawn(await latest());
    await waitFor(async () => (await frame(`document.querySelector('.tile[data-photo="ph1"] img')?.getAttribute('src')?.slice(0, 15) ?? ''`)) === 'data:image/png;', '그림');
    assert.deepEqual(await picked(), ['ph1']);
    assert.equal(await textOf('#talkCount'), '1 photo selected');
    assert.equal(await textOf('#status'), '1 photo');
  });

  await step('잇달아 찍기: 둘째 사진(사진첩 버튼)도 더해지고 골라지며, 휴대폰 너비에서는 한 줄에 두 장이다', async () => {
    await take(bluePath, true);
    await waitFor(async () => (await screen()).photos.length === 2, '둘째 사진', 15000);
    await waitDrawn(await latest());
    await waitFor(async () => (await picked().then((x) => x.length)) === 2, '둘 다 골라짐');
    assert.equal(await textOf('#talkCount'), '2 photos selected');
    // 호스트의 휴대폰 배치는 화면 틀을 더 좁게 둘 수 있다(이 check 를 만들 때 375px 창에서 188px). 화면의 몸을 휴대폰 너비(375px)로 잠깐 두어
    // 화면 자체의 격자를 본다
    const hostWidth = await frame('innerWidth');
    results.push(`참고: 휴대폰 크기(375px) 호스트 안의 화면 틀 너비 ${hostWidth}px, 격자 ${await columns()}열`);
    await frame(`document.body.style.width = '375px'`);
    try {
      // 세로 스크롤 막대가 있으면 그만큼 좁다(휴대폰의 스크롤 막대는 자리를 차지하지 않는다)
      await waitFor(async () => (await frame(`Math.round(document.getElementById('grid').getBoundingClientRect().width)`)) >= 330, '375px 몸의 격자 너비');
      assert.equal(await columns(), 2);
    } finally {
      await frame(`document.body.style.width = ''`);
    }
    await shot('two-phone');
  });

  await step('그림이 아닌 파일: 알리고 사진을 더하지 않는다', async () => {
    const rev = await latest();
    await take(textPath);
    await waitFor(async () => /not a picture/.test((await textOf('#toast')) ?? ''), '그림이 아니라는 알림', 15000);
    assert.equal((await screen()).photos.length, 2);
    assert.equal(await latest(), rev);
  });

  await step('고르기만 한 것도 read_selection 이 읽는다: 사진 id, 파일 id, 보는 view', async () => {
    const sel = await waitFor(async () => { const t = await readSelection(); return /The person selected 2 photos/.test(t) ? t : null; }, '고른 사진 읽기');
    assert.match(sel, /1\. \(ph1\) file-\d+ "IMG_0001\.png", picture 400 x 300/);
    assert.match(sel, /2\. \(ph2\) file-\d+ "IMG_0002\.png", picture 300 x 400/);
    assert.match(sel, /read_content with view \{"photos":\["ph1","ph2"\]\}/);
  });

  await step('누르면 풀고 다시 고르며, 말을 적어 보내면 AI 가 말과 사진을 읽는다', async () => {
    await clickEl(mk('.tile[data-photo="ph1"] .pic'), '첫 사진');
    assert.deepEqual(await picked(), ['ph2']);
    assert.equal(await frame(`${mk('.tile[data-photo="ph1"] .pic')}.getAttribute('aria-pressed')`), 'false');
    await clickEl(mk('.tile[data-photo="ph1"] .pic'), '첫 사진');
    assert.deepEqual(await picked(), ['ph1', 'ph2']);
    await clickEl(mk('#talkSaid'), '말 칸');
    await typeText('Put the first one into my note');
    await key('Enter', 13);
    const toastSeen = [];
    await waitFor(async () => { const t = (await textOf('#toast')) ?? ''; if (t && !toastSeen.includes(t)) toastSeen.push(t); return /Sent to the AI/.test(t); }, '보냈다는 알림', 15000)
      .catch(async (e) => { throw new Error(`${e.message}, 알림 ${JSON.stringify(toastSeen)}, 말 칸 ${JSON.stringify(await frame(`({ v: document.getElementById('talkSaid').value, focus: document.activeElement?.id, hidden: document.getElementById('talk').hidden })`))}`); });
    const sel = await readSelection();
    assert.match(sel, /Put the first one into my note/);
    assert.match(sel, /The person selected 2 photos/);
  });

  await step('AI 의 붙인 말과 차례가 화면에 보인다', async () => {
    await aiApply([{ op: 'photo.caption', input: { photo: 'ph2', caption: 'Blue door' } }, { op: 'photo.move', input: { photo: 'ph2', after: 'start' } }]);
    await waitDrawn(await latest());
    assert.deepEqual(await frame(`[...document.querySelectorAll('.tile')].map((t) => t.dataset.photo)`), ['ph2', 'ph1']);
    assert.equal(await textOf('.tile[data-photo="ph2"] .cap .text'), 'Blue door');
  });

  await step('지우기: 휴지통은 먼저 묻고, 취소하면 그대로, 지우기를 누르면 사진이 빠진다(파일은 남는다)', async () => {
    await clickEl(mk('.tile[data-photo="ph1"] .del'), '휴지통');
    assert.equal(await textOf('.tile[data-photo="ph1"] .confirm p'), 'Delete this photo?');
    await shot('confirm-phone');
    await clickEl(mk('.tile[data-photo="ph1"] .confirm [data-act="no"]'), '취소');
    assert.equal(await countOf('.confirm'), 0);
    assert.equal((await screen()).photos.length, 2);
    const file = (await screen()).photos.find((p) => p.id === 'ph1').file;
    await clickEl(mk('.tile[data-photo="ph1"] .del'), '휴지통');
    await clickEl(mk('.tile[data-photo="ph1"] .confirm [data-act="yes"]'), '지우기');
    await waitFor(async () => (await screen()).photos.length === 1, '지운 사진', 15000);
    await waitDrawn(await latest());
    assert.deepEqual(await picked(), ['ph2']);
    // 파일은 작업에 남아 AI 가 다시 넣을 수 있다
    await aiApply([{ op: 'photo.add', input: { file } }]);
    await waitDrawn(await latest());
    assert.equal(await countOf('.tile'), 2);
  });

  await step('출력: read_image 는 사진을 그리고, read_content 는 줄인 사진을, 저장한 HTML 에는 사진 둘이 data: 주소로 든다', async () => {
    const one = await screens.readImage(ai, { size: 200, view: { photo: 'ph2' } });
    assert.deepEqual([one.png.width, one.png.height], [150, 200]);
    assert.deepEqual(decodePng(one.png.bytes).rgba(75, 100), [30, 60, 220, 255]);
    const items = await screens.readContent(ai, {});
    assert.equal(items.filter((x) => x.type === 'image').length, 2);
    const saved = await screens.saveOutputByAi(ai, null, { format: 'html' });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const f = await screens.outputFile(ai, saved.output);
    const body = Buffer.isBuffer(f.body) ? f.body : Buffer.concat(await Readable.from(f.body).toArray());
    const html = body.toString('utf8');
    assert.equal((html.match(/<img src="data:image\/png;base64,/g) ?? []).length, 2);
    assert.match(html, /Blue door/);
    const png = await screens.saveOutputByAi(ai, null, { format: 'png' });
    assert.equal(png.ok, true, JSON.stringify(png));
  });

  await step('컴퓨터 크기의 창: 한 줄에 네 장 넘게 들어가고 버튼은 그대로다', async () => {
    await send('Emulation.setDeviceMetricsOverride', PC);
    await sleep(500);
    assert.ok((await columns()) >= 4, String(await columns()));
    assert.equal(await frame(`document.getElementById('takeBtn').hidden`), false);
    await shot('pc');
    await send('Emulation.setDeviceMetricsOverride', PHONE);
  });

  await step('한국어 화면: 호스트가 ko 를 주면 버튼과 안내가 한국어다(붙인 말은 그대로)', async () => {
    const ko = await startCoreServer({ engine, auth, plugins, port: PORT + 2, language: 'ko' });
    try {
      await send('Page.navigate', { url: `${ko.url}/#key=${humanKey}` });
      await waitFor(async () => (await textOf('#takeLabel')) === '사진 찍기', '한국어 버튼');
      assert.equal(await textOf('#status'), '사진 2장');
      assert.equal(await textOf('.tile[data-photo="ph2"] .cap .text'), 'Blue door');
      await shot('ko-phone');
    } finally {
      await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });
      await ko.close();
    }
  });

  assert.equal(problems.length, 0, `브라우저 오류: ${problems.join(' / ')}`);
} catch (e) {
  results.push(`실패: ${e.message}`);
  process.exitCode = 1;
} finally {
  console.log(results.join('\n'));
  if (problems.length) console.log(`브라우저 오류 ${problems.length}개:\n${problems.join('\n')}`);
  // 브라우저에게 스스로 끝내라고 먼저 말한다. Windows 에서는 kill 만으로 Edge 가 남을 수 있다(노트의 check 와 같다)
  await Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]);
  ws.close();
  browser.kill();
  await server.close();
  await storage.close();
  await sleep(300);
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
process.exit(process.exitCode ?? 0);
