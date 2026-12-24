// 실제 코어와 실제 호스트 화면으로 HTML 발표 화면의 버튼을 눌러 html-slides.md 10절 기준을 끝까지 돌려 본다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-html-slides/check/core.check.mjs
// 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다). AI 의 조작과 read_selection 은
// 코어의 Engine 과 Generations 를 직접 부른다. 사람의 일은 모두 화면을 눌러서 한다.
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
import { encodePng } from '../../../tests/fixtures/image-encode.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.AIC_PORT ?? 4471);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-html-slides-core-'));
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
const made = await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: '발표 확인', plugin: 'aic.html-slides' });
const doc = made.documentId;
const ai = { documentId: doc, participant: AI_ID, tool: { name: 'check' } };
let reqNo = 0;
const latest = () => storage.transaction(doc, async (tx) => (await tx.latestRevision()));
async function aiApply(steps) {
  const r = await engine.apply(ai, { requestId: `ai-${(reqNo += 1)}`, base: await latest(), steps });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}
// 사람이 화면에서 고친 것은 AI 가 다음 조작을 보낼 때 합쳐진다. 그 전에는 사람의 보기에 다른 참여자의 변경을 얹어 화면과 같은 것을 읽는다
const human = { documentId: doc, participant: HUMAN_ID, tool: { name: 'check' } };
const screenJson = async () => { const r = await reads.readConcept(human, null, null, { forScreen: true }); return r.withOthers ?? r.body; };
/** n쪽 페이지에서 글이 text 인 요소의 번호(0.2.0 부터 요소는 data-aic-key 번호로 가리킨다). */
const idOf = async (n, text) => (await screenJson()).slides[n - 1].elements.find((e) => e.original === text).id;
const readSelection = async (id = null) => (await generations.readAnySelection(ai, id)).text;
const currentSelection = () => storage.transaction(doc, (tx) => tx.currentConceptSelection(HUMAN_ID));
// 화면 글을 영어로 고정한다. 데이터 폴더 없이 켠 코어는 언어를 고른 적이 없으면 한국어를 답한다(032 36절). 한국어 화면은 마지막 단계가 따로 켠 코어로 본다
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
  // 검사의 코어는 사용 통계를 두지 않아(startCoreServer 에 usage 가 없다) AIC 화면이 읽는 /api/usage-stats 가 404 다. 플러그인과 상관없다
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon|\/api\/usage-stats$/.test(m.params.entry.url ?? '')) problems.push(`${m.params.entry.text}${m.params.entry.url ? ` (${m.params.entry.url})` : ''}`);
};
await send('Runtime.enable');
await send('Page.enable');
await send('Log.enable');
await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true });
await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1100, deviceScaleFactor: 1, mobile: false });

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
/** url 로 고른 frame 안에서 식을 돌린다. 다른 프로세스의 frame 이면 그 세션에서 돈다. 격리된 world 라 DOM 만 본다. */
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
const plugin_ = (expr) => inFrame((f) => /html-slides/.test(f.url), expr);
const inner = (expr) => inFrame((f) => f.url === 'about:srcdoc', expr);
const framePos = () => main(`(() => { const b = document.getElementById('view').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
async function toPage(p) {
  const f = await framePos();
  const fr = await plugin_(`(() => { const e = document.getElementById('frame'); e.scrollIntoView({ block: 'nearest' }); const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, scale: b.width / e.offsetWidth }; })()`);
  return { x: f.x + fr.x + p.x * fr.scale, y: f.y + fr.y + p.y * fr.scale };
}
// modifiers 는 CDP 의 값이다(Ctrl 2, Shift 8). 여러 요소 고르기(html-slides.md 20절)를 사람이 누르는 그대로 본다
const CTRL = 2, SHIFT = 8;
const mouse = (type, p, modifiers = 0) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, modifiers });
async function clickAt(q, modifiers = 0) { await mouse('mouseMoved', q, modifiers); await mouse('mousePressed', q, modifiers); await mouse('mouseReleased', q, modifiers); }
const clickInner = async (p, modifiers = 0) => clickAt(await toPage(p), modifiers);
async function dragInner(a, b) {
  const p = await toPage(a), q = await toPage(b);
  await mouse('mouseMoved', p);
  await mouse('mousePressed', p);
  for (let i = 1; i <= 6; i += 1) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x + ((q.x - p.x) * i) / 6, y: p.y + ((q.y - p.y) * i) / 6, button: 'left', buttons: 1 });
  await mouse('mouseReleased', q);
}
/** 플러그인 화면의 요소를 보이게 내린 뒤 누를 점을 잰다. 내리기가 호스트 문서까지 번지면 다른 프로세스라 늦게 끝나므로,
 *  두 번 잰 값이 같아질 때까지 기다린다(보내는 칸을 슬라이드 아래로 옮긴 뒤 드러났다, 2026-11-18). */
async function pluginPoint(selectorExpr, what) {
  await waitFor(() => plugin_(`(() => { const b = ${selectorExpr}; if (!b || b.disabled) return null; b.scrollIntoView({ block: 'center' }); return true; })()`), what);
  const at = async () => {
    const b = await plugin_(`(() => { const b = ${selectorExpr}; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const f = await framePos();
    return { x: f.x + b.x, y: f.y + b.y };
  };
  let last = await at();
  for (let i = 0; i < 20; i += 1) {
    await sleep(100);
    const now = await at();
    if (now.x === last.x && now.y === last.y) return now;
    last = now;
  }
  return last;
}
/** 이름(글자나 aria-label)으로 버튼을 찾는다. 아이콘 버튼은 글자 없이 aria-label 로 이름을 둔다(화면 줄이기, 2026-11-24). */
const findButton = (label) => `[...document.querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(label)} || x.getAttribute('aria-label') === ${JSON.stringify(label)})`;
/** 닫힌 편집 칸이나 접힌 칸(보기 메뉴, 요소 목록 등) 안에 있으면 사람이 하듯 위쪽 줄의 [편집 칸] 과 칸의 이름을 눌러 먼저 연다. */
async function reveal(selectorExpr, what) {
  await waitFor(() => plugin_(`Boolean(${selectorExpr})`), what);
  if (await plugin_(`(() => { const b = ${selectorExpr}; return Boolean(b.closest('#side') && document.getElementById('side').hidden); })()`)) {
    await clickAt(await pluginPoint(findButton('Edit panel'), '편집 칸 버튼'));
    await waitFor(() => plugin_(`!document.getElementById('side').hidden`), '편집 칸이 열림');
  }
  const closed = `(() => { const b = ${selectorExpr}; let d = null; for (let x = b && b.parentElement; x; x = x.parentElement) if (x.tagName === 'DETAILS' && !x.open) d = x; return d && d.querySelector(':scope > summary'); })()`;
  for (let i = 0; i < 4 && (await plugin_(`Boolean(${closed})`)); i += 1) await clickAt(await pluginPoint(closed, `${what} 를 감싼 접힌 칸`));
}
const clickButton = async (label) => { await reveal(findButton(label), `${label} 버튼`); await clickAt(await pluginPoint(findButton(label), `${label} 버튼`)); };
async function typeInto(aria, text) {
  await clickAt(await pluginPoint(`document.querySelector('[aria-label=${JSON.stringify(aria)}]')`, `${aria} 칸`));
  await send('Input.insertText', { text });
}
const boxes = (keys) => inner(`(() => { const o = {}; for (const k of ${JSON.stringify(keys)}) { const b = document.querySelector('[data-aic-key="' + k + '"]').getBoundingClientRect(); o[k] = { x: b.left, y: b.top, width: b.width, height: b.height, bottom: b.bottom }; } return o; })()`);
// 편집 칸은 닫힌 채 시작하고 칸 안의 일부는 접혀 있으므로, 보이는 글(innerText)이 아니라 들어 있는 글(textContent)을 읽는다
const sideText = () => plugin_(`document.getElementById('side').textContent`);
const drawnRev = () => main('drawnRev');
const waitDrawn = (rev) => waitFor(async () => (await drawnRev()) === rev && (await main(`renderedRevs.has(${JSON.stringify(rev)})`)), `화면이 ${rev} 를 그림`, 15000);
const redrawnAt = async () => (await currentSelection())?.redrawnAt ?? null;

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

const visibleSlide = () => inner(`document.querySelector('.aic-slide:not([hidden])')?.id ?? null`);
/** 보이는 페이지 안 요소의 페이지 기준 상자(1920×1080 CSS px). */
const slideBoxes = (keys) => inner(`(() => { const s = document.querySelector('.aic-slide:not([hidden])').getBoundingClientRect(); const k = s.width / 1920; const o = {}; for (const id of ${JSON.stringify(keys)}) { const b = document.querySelector('[data-aic-key="' + id + '"]').getBoundingClientRect(); o[id] = { x: (b.left - s.left) / k, y: (b.top - s.top) / k, width: b.width / k, height: b.height / k, bottom: (b.bottom - s.top) / k }; } return o; })()`);
/** 옆 칸 페이지 목록의 n째를 누른다. */
const clickPage = async (n) => clickAt(await pluginPoint(`document.querySelectorAll('.pages button.pick')[${n - 1}]`, `${n}쪽 버튼`));
const KEY_CODES = { ArrowRight: 39, ArrowLeft: 37, Escape: 27, ' ': 32, End: 35, Home: 36 };
async function key(k, sessionId) {
  for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code: k === ' ' ? 'Space' : k, windowsVirtualKeyCode: KEY_CODES[k] ?? 0 }, sessionId);
}

await step('기준 1: 빈 작업에서 두 샘플을 번갈아 보고, 고른 이유를 적어 4쪽 발표 자료를 시작한다', async () => {
  await waitDrawn(await latest());
  const caps = await main('METHODS.capabilities()');
  assert.equal(caps.conceptSelection, true);
  assert.ok(caps.output.includes('html'));
  assert.match(await sideText(), /Sample: Light lecture[\s\S]*1\. Cover/);
  await clickButton('Dark keynote');
  await waitFor(async () => /Sample: Dark keynote/.test(await sideText()), 'Dark keynote 펼침');
  await waitFor(() => inner(`getComputedStyle(document.querySelector('.aic-slide')).backgroundColor === 'rgb(17, 19, 22)'`), '어두운 테마');
  await clickButton('Light lecture');
  await waitFor(() => inner(`getComputedStyle(document.querySelector('.aic-slide')).backgroundColor === 'rgb(251, 250, 247)'`), '밝은 테마');
  await typeInto('Reason for picking (optional)', '설명이 많은 강의라서');
  await clickButton('Start a deck from this sample');
  await waitFor(async () => /Pages \(4\)/.test(await sideText()), '페이지 넷');
  await waitDrawn(await latest());
  const j = await screenJson();
  assert.equal(j.deck.sample.id, 'light-lecture');
  assert.equal(j.deck.reason, '설명이 많은 강의라서');
  assert.match(await sideText(), /Source [\d,]+ characters, can be saved to AiAkiv/);
});

await step('기준 2: 페이지를 더하고 옮기면 이동 줄과 다음 링크가 새 차례를 따르고, 링크를 특정 페이지로 바꾼다', async () => {
  const j = await screenJson();
  const [s1, s2] = [j.slides[0].id, j.slides[1].id];
  await clickButton('Add a sample layout after this page');
  await waitFor(async () => (await screenJson()).slides.length === 5, '다섯째 페이지');
  await waitDrawn(await latest());
  const k = await screenJson();
  const added = k.slides[1].id;
  assert.deepEqual(k.deck.order.slice(0, 3), [s1, added, s2]);
  await waitFor(async () => (await visibleSlide()) === added, '더한 페이지로 감');
  assert.equal(await inner(`document.getElementById(${JSON.stringify(added)}).querySelector('.aic-num').textContent`), '2 / 5');
  const start = await idOf(1, 'Start');
  assert.equal(start, 'start', '첫 페이지는 샘플의 이름을 지킨다');
  assert.equal(await inner(`document.querySelector('[data-aic-key="${start}"]').getAttribute('href')`), `#${added}`);
  await clickButton('Move later');
  await waitFor(async () => (await screenJson()).deck.order[2] === added, '셋째로 옮김');
  await waitDrawn(await latest());
  // AI 가 마무리 페이지의 링크를 둘째 페이지로 바꾼다
  const again = await idOf(5, 'Back to start');
  await aiApply([{ op: 'link.set', input: { element: again, target: s2 } }]);
  await waitDrawn(await latest());
  assert.equal(await inner(`document.querySelector('[data-aic-key="${again}"]').getAttribute('href')`), `#${s2}`);
});

await step('기준 4: 발표 미리보기에서 키, 클릭, 링크로 넘기고 Esc 로 돌아온다', async () => {
  const j = await screenJson();
  await clickPage(1);
  await waitFor(async () => (await visibleSlide()) === j.slides[0].id, '첫 페이지');
  await clickButton('Presentation preview');
  await waitFor(() => plugin_(`document.body.classList.contains('present') && Math.abs(document.getElementById('frameBox').getBoundingClientRect().width - innerWidth) < 2`), '플러그인 영역을 채움');
  await sleep(300);
  await key('ArrowRight');
  await waitFor(async () => (await visibleSlide()) === j.slides[1].id, '키로 다음');
  const fp = await framePos();
  const pr = await plugin_(`(() => { const b = document.getElementById('frame').getBoundingClientRect(); return { x: b.left + b.width * 0.3, y: b.top + b.height * 0.5 }; })()`);
  await clickAt({ x: fp.x + pr.x, y: fp.y + pr.y });
  await waitFor(async () => (await visibleSlide()) === j.slides[2].id, '빈 곳 클릭으로 다음');
  await key('End');
  await waitFor(async () => (await visibleSlide()) === j.slides[4].id, '끝 페이지');
  const again = await idOf(5, 'Back to start');
  const b = (await boxes([again]))[again];
  await clickInner({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
  await waitFor(async () => (await visibleSlide()) === j.slides[1].id, '링크로 둘째 페이지');
  assert.ok((await inner('location.href')).startsWith('about:srcdoc'));
  // AIC 안에서는 전체화면 허용이 없어 버튼이 숨는다(1절 결정)
  assert.equal(await inner(`document.querySelector('.aic-slide:not([hidden]) .aic-fs').hidden`), true);
  await key('Escape');
  await waitFor(() => plugin_(`!document.body.classList.contains('present')`), 'Esc 로 돌아옴');
});

let gapAtSelection = null;
let titleId = null;
let subId = null;
await step('기준 3: 표지의 제목과 부제 사이를 끌어 보내면 AI 가 페이지 기준 간격을 읽는다', async () => {
  const j = await screenJson();
  await clickPage(1);
  await waitFor(async () => (await visibleSlide()) === j.slides[0].id, '첫 페이지');
  titleId = await idOf(1, 'Painting Landscapes with Light');
  subId = await idOf(1, 'The basics of color and distance');
  const b = await boxes([titleId, subId]);
  const y = (b[titleId].bottom + b[subId].y) / 2;
  await dragInner({ x: b[titleId].x - 20, y: y - 2 }, { x: b[titleId].x + 200, y: y + 2 });
  await waitFor(async () => /Picked area \(page 1\)/.test(await sideText()), '가리킨 영역');
  // 보내기 전에도 AI 는 고른 것을 read_selection 으로 읽는다(032 30절 11번). 선택 id 는 없고 보내면 사라진다
  // AI 가 읽는 글은 영어다(concept.ts 의 PICK_LABEL)
  const picked = await waitFor(async () => { const t = await readSelection(); return /Picked on screen now \(not sent\)/.test(t) ? t : null; }, '고른 것을 AI 가 읽음');
  assert.match(picked, new RegExp(`vertical gap between \\[${titleId}\\] h1 "Painting Landscapes with Light" and \\[${subId}\\] p "The basics of color and distance"`));
  await typeInto('What to tell the AI about the picked place', '여기가 좁아');
  await clickButton('Send to AI');
  const sel = await waitFor(currentSelection, '코어에 보관된 선택');
  assert.deepEqual(sel.records, [j.slides[0].id], '선택이 걸친 record 는 그 페이지다(요소는 record 가 아니라 번호다)');
  const text = await readSelection();
  const m = new RegExp(`vertical gap between \\[${titleId}\\] h1 "Painting Landscapes with Light" and \\[${subId}\\] p "The basics of color and distance": ([\\d.]+) CSS px`).exec(text);
  assert.ok(m, text);
  gapAtSelection = Number(m[1]);
  const sb = await slideBoxes([titleId, subId]);
  assert.ok(Math.abs(gapAtSelection - (sb[subId].y - sb[titleId].bottom)) < 0.6, `${gapAtSelection} ${JSON.stringify(sb)}`);
  // 테마의 gap 28px 이 페이지 기준 값으로 읽힌다. 화면에서는 줄여 보이지만 측정값은 줄지 않는다
  assert.ok(Math.abs(gapAtSelection - 28) < 1, String(gapAtSelection));
  assert.match(text, /page 1920×1080, screen scale \d+(\.\d+)?%/);
});

await step('기준 3: AI 가 부제 위 여백을 넣으면 다시 그린 간격을 같은 기준으로 읽는다', async () => {
  const at = await redrawnAt();
  await aiApply([{ op: 'style.set', input: { element: subId, property: 'margin-top', value: '40px' } }]);
  await waitDrawn(await latest());
  await waitFor(async () => { const r = await redrawnAt(); return r && r !== at; }, '새 다시 잰 값', 15000);
  const text = await readSelection();
  const m = new RegExp(`"The basics of color and distance": ([\\d.]+) CSS px \\(was ${gapAtSelection}\\)`).exec(text);
  assert.ok(m, text);
  assert.ok(Math.abs(Number(m[1]) - (gapAtSelection + 40)) < 1, m[1]);
});

await step('기준 4: 저장한 파일을 네트워크 없이 열면 같은 배치로 넘기고 전체화면이 된다', async () => {
  const sb = await slideBoxes([titleId, subId]);
  await clickButton('Save as HTML file');
  const file = path.join(downloads, 'light-lecture-slides.html');
  await waitFor(() => fs.existsSync(file) && fs.statSync(file).size > 0, '내려받은 파일');
  await sleep(300);
  const saved = fs.readFileSync(file, 'utf8');
  assert.match(saved, new RegExp(`revision ${await latest()}`));
  assert.doesNotMatch(saved, /data-aic-overlay|asset:/);
  assert.equal((saved.match(/<section class="aic-slide"/g) ?? []).length, 5);
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);
  await send('Network.enable', {}, sessionId);
  await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 }, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false }, sessionId);
  await send('Page.navigate', { url: `file:///${file.replace(/\\/g, '/')}` }, sessionId);
  await sleep(800);
  const ev = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId)).result.value;
  const got = await ev(`(() => { const s = document.querySelector('.aic-slide:not([hidden])').getBoundingClientRect(); const k = s.width / 1920; const o = {}; for (const id of ${JSON.stringify([titleId, subId])}) { const b = document.querySelector('[data-aic-key="' + id + '"]').getBoundingClientRect(); o[id] = { x: (b.left - s.left) / k, y: (b.top - s.top) / k, width: b.width / k, height: b.height / k }; } return { o, k, img: document.querySelector('img.art').naturalWidth }; })()`);
  assert.ok(Math.abs(got.k - 1280 / 1920) < 0.001, `배율 ${got.k}`);
  assert.ok(got.img > 0, '그림이 파일 안에 있다');
  for (const id of [titleId, subId]) for (const p of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(got.o[id][p] - sb[id][p]) < 1.5, `${id}.${p}: 화면 ${sb[id][p]}, 파일 ${got.o[id][p]}`);
  const vis = () => ev(`document.querySelector('.aic-slide:not([hidden])').id`);
  const order = (await screenJson()).deck.order;
  assert.equal(await vis(), order[0]);
  await key('ArrowRight', sessionId);
  await waitFor(async () => (await vis()) === order[1], '파일에서 키로 다음');
  assert.equal(await ev('location.hash'), `#${order[1]}`);
  // 전체화면 버튼은 보이고, 누르면 전체화면이 된다
  assert.equal(await ev(`document.querySelector('.aic-slide:not([hidden]) .aic-fs').hidden`), false);
  const at = await ev(`(() => { const b = document.querySelector('.aic-slide:not([hidden]) .aic-fs').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  for (const t of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type: t, x: at.x, y: at.y, button: 'left', buttons: t === 'mouseReleased' ? 0 : 1, clickCount: 1 }, sessionId);
  await waitFor(() => ev('document.fullscreenElement === document.documentElement'), '전체화면');
  await send('Target.closeTarget', { targetId });
});

await step('AI 가 쓴 페이지의 스크립트는 안쪽 화면에서 돌고 플러그인 화면과 호스트에 닿지 못한다. 페이지 지우기는 한 번 더 묻는다', async () => {
  const saved = fs.readdirSync(downloads).length;
  const script = [
    'const out = document.getElementById("out");',
    'out.textContent = "ran";',
    'let reached = "blocked";',
    'try { reached = window.parent.document.title ? "reached" : "reached"; } catch (e) {}',
    'out.dataset.parent = reached;',
    // 플러그인 화면인 척 호스트를 부르려 해도 플러그인 화면은 안쪽 화면의 메시지를 호스트로 넘기지 않고, 호스트는 플러그인 화면이 보낸 것만 받는다
    'try { window.parent.postMessage({ aic: 1, id: 999, method: "saveOutput", params: { base: "x", format: "html" } }, "*"); window.top.postMessage({ aic: 1, id: 998, method: "saveOutput", params: { format: "html" } }, "*"); } catch (e) {}',
  ].join(' ');
  const r = await aiApply([{ op: 'slide.write', as: '$live', input: { html: `<div class="page list"><h2 class="heading">Live</h2><p id="out">waiting</p><script>${script}</script></div>` } }]);
  const live = r.ids.$live;
  await waitDrawn(await latest());
  const ran = await waitFor(() => inner(`(() => { const o = document.getElementById('out'); return o && o.textContent === 'ran' ? { parent: o.dataset.parent, origin: String(window.origin) } : null; })()`), '스크립트가 돈다');
  assert.equal(ran.parent, 'blocked', '안쪽 화면은 플러그인 화면의 DOM 에 닿지 못한다');
  assert.equal(ran.origin, 'null', '안쪽 화면은 출처가 나뉘어 있다');
  await sleep(800);
  assert.equal(fs.readdirSync(downloads).length, saved, '안쪽 화면이 보낸 저장 요청은 호스트로 가지 않는다');
  // 사람이 그 페이지를 지운다. 처음 누르면 한 번 더 묻고 [Remove] 로 지운다
  await clickPage(6);
  await waitFor(async () => (await visibleSlide()) === live, '여섯째 페이지');
  await clickButton('Remove this page');
  assert.ok((await screenJson()).deck.order.includes(live), '한 번 누르면 아직 지우지 않는다');
  await clickButton('Remove');
  await waitFor(async () => !(await screenJson()).deck.order.includes(live), '지운 페이지');
  await waitDrawn(await latest());
});

await step('작업의 파일: 코어가 지닌 그림을 페이지에 두면 화면은 readFile 의 줄인 그림을 원본 크기로 그리고, 저장 파일에는 코어가 원본을 넣는다', async () => {
  // 사람이 파일을 넣는 것은 호스트의 파일 고르기 창이라 누를 수 없다. 같은 일을 하는 코어의 올리기 주소로 넣는다
  const res = await fetch(`${server.url}/api/documents/${doc}/files?name=${encodeURIComponent('Light Map.png')}`, { method: 'POST', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/octet-stream' }, body: new Uint8Array(encodePng(2000, 1200, { color: [30, 120, 200, 255] })) });
  assert.equal(res.status, 200);
  const file = (await res.json()).file;
  assert.equal(file.kind, 'image');
  const order = (await screenJson()).deck.order;
  const target = order[order.length - 1];
  await aiApply([{ op: 'file.add', input: { file: file.id, fileName: 'Light Map.png', slide: target, insert: 'image', width: 2000, height: 1200 } }]);
  await waitDrawn(await latest());
  const j = await screenJson();
  assert.deepEqual(j.files.map((x) => [x.name, x.file, x.facts?.width]), [['light-map', file.id, 2000]]);
  assert.match((await reads.readConcept(ai, null)).text, new RegExp(`asset:light-map = ${file.id}: image "Light Map\\.png", image/png, 2000×1200px`));
  // AI 가 read_content 로 그 페이지를 읽으면 보이는 글과 함께 코어가 줄인 그림이 붙는다(코어 032 38절)
  const items = await new ConceptScreens(engine, reads).readContent(ai, { view: { slide: target } });
  assert.ok(items.some((x) => x.type === 'text' && x.text.includes('asset:light-map on page')), JSON.stringify(items.filter((x) => x.type === 'text')));
  assert.ok(items.some((x) => x.type === 'image' && x.bytes.length > 0), '파일 조각에 그림이 붙는다');
  await clickPage(order.length);
  await waitFor(async () => (await visibleSlide()) === target, '마지막 페이지');
  const img = await waitFor(() => inner(`(() => { const i = [...document.images].find((x) => x.alt === 'Light Map.png'); return i && i.complete && i.naturalWidth > 0 && i.src.startsWith('data:image/') ? { natural: i.naturalWidth, attr: i.getAttribute('width') } : null; })()`), '줄인 그림을 그림', 15000);
  assert.equal(img.attr, '2000');
  assert.ok(img.natural <= 1024, `화면은 줄인 그림이다(${img.natural}px)`);
  // 앞 단계와 같은 이름으로 내려받으므로 그림이 든 새 파일이 될 때까지 기다린다
  await clickButton('Save as HTML file');
  const saved = await waitFor(() => { const n = fs.readdirSync(downloads).find((x) => x.endsWith('.html') && fs.readFileSync(path.join(downloads, x), 'utf8').includes('alt="Light Map.png"')); return n ? fs.readFileSync(path.join(downloads, n), 'utf8') : null; }, '그림이 든 내려받은 파일');
  assert.doesNotMatch(saved, /asset:light-map/);
  const m = /<img src="(data:image\/png;base64,[^"]+)" alt="Light Map\.png"/.exec(saved);
  assert.ok(m, '저장 파일에는 원본이 data: 주소로 들어간다');
  assert.equal(Buffer.from(m[1].split(',')[1], 'base64').readUInt32BE(16), 2000, '원본의 폭');
  await aiApply([{ op: 'file.remove', input: { name: 'light-map' } }]);
  await waitDrawn(await latest());
  assert.deepEqual((await screenJson()).files, []);
});

await step('움직이는 SVG: 페이지가 나타날 때 그 페이지의 SVG 그림이 처음부터 다시 돈다(화면과 저장 파일, html-slides.md 17절)', async () => {
  // 빨간 막대가 4초 동안 왼쪽에서 오른쪽으로 가고 끝에 멈춘다(SMIL). 고치기 전에는 다른 페이지에 5초 있다 돌아오면 끝에 멈춰 있었다
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="100" viewBox="0 0 400 100"><rect width="400" height="100" fill="#fff"/><rect width="20" height="100" fill="#f00"><animate attributeName="x" from="0" to="380" dur="4s" fill="freeze"/></rect></svg>';
  const res = await fetch(`${server.url}/api/documents/${doc}/files?name=${encodeURIComponent('run.svg')}`, { method: 'POST', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/octet-stream' }, body: new TextEncoder().encode(svg) });
  assert.equal(res.status, 200);
  const file = (await res.json()).file;
  const order = (await screenJson()).deck.order;
  const target = order[order.length - 1];
  await aiApply([{ op: 'file.add', input: { file: file.id, fileName: 'run.svg', slide: target, insert: 'image', width: 1600, height: 400 } }]);
  await waitDrawn(await latest());
  const imgExpr = `[...document.images].find((x) => x.alt === 'run.svg')`;
  /** 화면 사진에서 막대의 왼쪽 끝이 그림 폭의 몇 분의 몇에 있는지. */
  const barAt = async () => {
    const r = await inner(`(() => { const r = ${imgExpr}.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; })()`);
    const a = await toPage({ x: r.x, y: r.y }), b = await toPage({ x: r.x + r.width, y: r.y + r.height });
    const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: a.x, y: a.y + (b.y - a.y) / 2, width: b.x - a.x, height: 2, scale: 1 } });
    return main(`new Promise((ok) => { const im = new Image(); im.onload = () => { const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const g = c.getContext('2d'); g.drawImage(im, 0, 0); const d = g.getImageData(0, 0, im.width, 1).data; for (let x = 0; x < im.width; x += 1) if (d[x * 4] > 200 && d[x * 4 + 1] < 90 && d[x * 4 + 2] < 90) { ok(x / im.width); return; } ok(-1); }; im.src = 'data:image/png;base64,${shot.data}'; })`);
  };
  await clickPage(1);
  await waitFor(async () => (await visibleSlide()) === order[0], '첫 페이지');
  await sleep(5000);
  await clickPage(order.length);
  await waitFor(async () => (await visibleSlide()) === target, '마지막 페이지');
  const src = await inner(`${imgExpr}.getAttribute('src').slice(0, 40)`);
  assert.match(src, /^data:image\/svg\+xml;aic-run=\d+[;,]/, `화면의 그림은 SVG 이고 나타날 때 새 그림으로 읽는다(${src})`);
  await sleep(400);
  const early = await barAt();
  assert.ok(early >= 0 && early < 0.5, `돌아온 직후 막대가 앞쪽에 있다(${early})`);
  await sleep(2500);
  const later = await barAt();
  assert.ok(later > early + 0.2, `그 뒤로 움직인다(${early} 에서 ${later})`);
  // 저장 파일에는 코어가 원본을 data:image/svg+xml 로 넣고, 같은 이동 스크립트가 같은 일을 한다
  for (const n of fs.readdirSync(downloads)) fs.rmSync(path.join(downloads, n));
  await clickButton('Save as HTML file');
  const saved = await waitFor(() => { const n = fs.readdirSync(downloads).find((x) => x.endsWith('.html')); return n ? fs.readFileSync(path.join(downloads, n), 'utf8') : null; }, '움직이는 SVG 가 든 내려받은 파일');
  assert.match(saved, /<img src="data:image\/svg\+xml;base64,[^"]+"[^>]*alt="run\.svg"/);
  assert.ok(saved.includes('aic-run='), '저장 파일의 이동 스크립트도 다시 돌린다');
  await aiApply([{ op: 'file.remove', input: { name: 'run' } }]);
  await waitDrawn(await latest());
});

/** 옆 칸의 "새 문구" 칸을 비우고 글을 넣는다. 칸에는 지금 문구가 들어 있어 이어 쓰면 안 된다. */
const setNewText = (text) => plugin_(`(() => { const i = document.querySelector('[aria-label="New text"]'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const clickElement = async (id, modifiers = 0) => { const b = (await boxes([id]))[id]; await clickInner({ x: b.x + b.width / 2, y: b.y + b.height / 2 }, modifiers); };

await step('선택 설명의 상태: 사람이 페이지를 옮기고 제목을 고친 직후 그 제목을 가리켜 보내면, AI 가 합치기 전이라도 사람 화면과 같은 상태로 읽는다(032 30절 3번, rawdev 2026-11-18)', async () => {
  const j = await screenJson();
  const moved = j.slides[1].id;
  await clickPage(2);
  await waitFor(async () => (await visibleSlide()) === moved, '둘째 페이지');
  // 사람이 화면에서 둘째 페이지를 셋째로 옮기고, 그 페이지의 제목을 고친다. AI 는 아직 조작을 보내지 않았다
  await clickButton('Move later');
  await waitFor(async () => (await screenJson()).deck.order[2] === moved, '셋째로 옮김');
  await waitDrawn(await latest());
  const heading = (await screenJson()).slides[2].elements.find((e) => e.tag === 'h2').id;
  const before = (await reads.readConcept(ai, null, null, { forScreen: true })).body;
  assert.equal(before.deck.order.indexOf(moved), 1, 'AI 의 상태에는 아직 옮기기 전 차례다');
  await clickElement(heading);
  await waitFor(async () => /Picked element \(page 3\)/.test(await sideText()), '제목을 가리킴');
  await setNewText('사람이 고친 제목');
  await clickButton('Change text');
  await waitFor(async () => (await screenJson()).slides[2].elements.find((e) => e.id === heading).original === '사람이 고친 제목', '사람이 고친 문구');
  const humanRev = await latest();
  await waitDrawn(humanRev);
  // 사람은 고친 화면을 보고 그 제목을 다시 가리켜 보낸다
  await clickElement(heading);
  await waitFor(() => inner(`document.querySelector('[data-aic-key="${heading}"]').textContent === '사람이 고친 제목'`), '고친 제목을 그림');
  await typeInto('What to tell the AI about the picked place', '이 제목을 더 짧게');
  const prev = (await currentSelection())?.id;
  await clickButton('Send to AI');
  const sel = await waitFor(async () => { const s = await currentSelection(); return s && s.id !== prev ? s : null; }, '새 선택');
  const text = await readSelection();
  assert.match(text, new RegExp(`Pointed element: \\[${heading}\\] h2 "사람이 고친 제목", text at that time "사람이 고친 제목"`));
  // AI 자기 상태로 설명하면 지금 문구가 원래 것이고 페이지 번호도 옮기기 전이라 다르다고 나온다
  assert.doesNotMatch(text, /Text now:/);
  assert.match(text, new RegExp(`page ${moved} \\(page 3\\)`));
  assert.doesNotMatch(text, /page \d+ then, page \d+ now/);
  assert.match(text, /Described state: same as the person's screen\. Changes by other participants not yet in the shared history \([^)]*\) were laid on top/);
  assert.match(text, new RegExp(`shared history \\([^)]*${humanRev}[^)]*\\) were laid on top`));
  // AI 가 응답의 기준으로 고치면 사람의 변경이 합쳐지고, 그 뒤의 설명에는 얹은 변경이 없다
  await aiApply([{ op: 'text.set', input: { element: heading, text: '짧은 제목' } }]);
  await waitDrawn(await latest());
  const after = await readSelection(sel.id);
  assert.doesNotMatch(after, /Described state:/);
  assert.match(after, /Text now: "짧은 제목"/);
  assert.match(after, new RegExp(`page ${moved} \\(page 3\\)`));
});

await step('여러 요소: Shift 를 누른 채 누르면 같은 페이지의 요소를 더하고, 보내면 AI 가 실제 코어의 read_selection 으로 함께 고른 요소를 읽는다. 다른 페이지에서 더하며 누르면 새로 고른다(html-slides.md 20절)', async () => {
  const first = (await screenJson()).slides[0];
  const [a, b] = first.elements.filter((e) => e.original).map((e) => e.id);
  await clickPage(1);
  await waitFor(async () => (await visibleSlide()) === first.id, '첫 페이지');
  await clickElement(a);
  await waitFor(async () => /Picked element \(page 1\)/.test(await sideText()), '첫 요소를 고름');
  await clickElement(b, SHIFT);
  await waitFor(async () => /Picked elements \(2, page 1\)/.test(await sideText()), '두 요소를 함께 고름');
  const prev = (await currentSelection())?.id;
  await clickButton('Send to AI');
  const sel = await waitFor(async () => { const s = await currentSelection(); return s && s.id !== prev ? s : null; }, '새 선택');
  assert.equal(sel.payload.kind, 'elements');
  assert.deepEqual(sel.payload.elements, [a, b]);
  assert.equal(sel.payload.slide, first.id);
  const text = await readSelection();
  assert.match(text, /Picked elements \(2, in the order picked\):/);
  assert.match(text, new RegExp(`\\n {2}\\[${a}\\] [^\\n]*\\n {2}\\[${b}\\] `));
  assert.match(text, /The person picked these together\. Apply the request to all of them unless the message names one\./);
  // 둘째 페이지에서 Shift 로 누르면 그 페이지에서 새로 고른다
  const second = (await screenJson()).slides[1];
  const c = second.elements.find((e) => e.original).id;
  await clickPage(2);
  await waitFor(async () => (await visibleSlide()) === second.id, '둘째 페이지');
  await clickElement(c, SHIFT);
  await waitFor(async () => { const s = await sideText(); return /Picked element \(page 2\)/.test(s) && !/Picked elements/.test(s); }, '둘째 페이지에서 새로 고름');
  // Ctrl 로 같은 요소를 다시 누르면 빼서 고른 것이 없다
  await clickElement(c, CTRL);
  await waitFor(async () => /You have not picked anything yet\./.test(await sideText()), '고른 것이 없음');
});

// 한국어 화면(plugin-guide.md 4.4절). 같은 엔진에 언어를 'ko' 로 둔 코어를 하나 더 켜고 그 화면을 연다. 화면은 capabilities 의
// language 를 받은 뒤 고정 글과 그리는 글을 한국어로 바꾼다. 작업 내용(샘플 이름, 안쪽 문서)은 그대로다
let koServer = null;
await step('파일 넣기: 고른 요소가 빈 틀이면 그림을 그 안에 넣고, 그림이 페이지 밖으로 밀리면 사람에게 알린다(html-slides.md 18절)', async () => {
  // 사람이 [파일 넣기] 를 누르면 호스트가 파일 고르기 창(input type=file)을 연다. CDP 로 그 창을 가로채 파일을 준다
  const pick = path.join(tmp, 'place.svg');
  fs.writeFileSync(pick, '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900"><rect width="1600" height="900" fill="#3a7"/></svg>');
  await send('Page.setInterceptFileChooserDialog', { enabled: true });
  const chosen = [];
  const prev = ws.onmessage;
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.method === 'Page.fileChooserOpened') chosen.push(m.params); prev(e); };
  const addPicked = async () => {
    const n = chosen.length;
    await clickButton('Add file');
    const c = await waitFor(() => chosen[n], '파일 고르기 창');
    await send('DOM.setFileInputFiles', { files: [pick], backendNodeId: c.backendNodeId });
  };
  try {
    const order = (await screenJson()).deck.order;
    const target = order[order.length - 1];
    // 페이지를 꽉 채우는 그림 자리(코어 세션이 실제로 본 모양)
    await aiApply([{ op: 'slide.write', input: { slide: target, html: '<div class="picture" style="position:absolute;inset:0"><figure style="margin:0;height:100%"></figure></div>' } }]);
    await waitDrawn(await latest());
    await clickPage(order.length);
    await waitFor(async () => (await visibleSlide()) === target, '마지막 페이지');
    const figure = /<figure\b[^>]*data-aic-key="(e\d+)"/.exec((await screenJson()).slides.at(-1).html)?.[1] ?? (await screenJson()).slides.at(-1).elements.find((x) => x.tag === 'figure').id;
    await clickElement(figure);
    await waitFor(async () => (await currentSelection())?.payload?.element === figure || (await plugin_(`Boolean(document.querySelector('[aria-current="true"]'))`)), 'figure 를 고름');
    await addPicked();
    const img = await waitFor(() => inner(`(() => { const i = [...document.images].find((x) => x.alt === 'place.svg'); if (!i || !i.complete || !i.naturalWidth) return null; const s = document.querySelector('.aic-slide:not([hidden])').getBoundingClientRect(), b = i.getBoundingClientRect(); return { parent: i.parentElement.tagName, inside: b.top >= s.top - 1 && b.bottom <= s.bottom + 1 && b.height > 10 }; })()`), '틀 안에 넣은 그림', 15000);
    assert.deepEqual(img, { parent: 'FIGURE', inside: true }, '빈 figure 를 고르면 그림이 그 안에 들어가 페이지 안에 보인다');
    await sleep(800);
    assert.doesNotMatch(await plugin_(`document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent`), /outside the visible part/);
    // 이제 그림을 고르고 하나 더 넣으면 그 그림 뒤, 페이지 높이를 채운 figure 아래로 밀린다. 사람에게 알린다
    const first = (await screenJson()).slides.at(-1).elements.find((x) => x.tag === 'img').id;
    await clickElement(first);
    await addPicked();
    try {
      await waitFor(() => plugin_(`!document.getElementById('toast').hidden && /outside the visible part of the page/.test(document.getElementById('toast').textContent)`), '페이지 밖이라는 알림', 15000);
    } catch (e) {
      throw new Error(`${e.message}; 알림: ${await plugin_(`document.getElementById('toast').textContent`)}; 페이지: ${(await screenJson()).current.html.slice(-700)}`);
    }
    for (const name of (await screenJson()).files.map((x) => x.name)) await aiApply([{ op: 'file.remove', input: { name } }]);
    await waitDrawn(await latest());
  } finally {
    ws.onmessage = prev;
    await send('Page.setInterceptFileChooserDialog', { enabled: false });
  }
});

// AI 가 보인 곳(draft_ai_show_on_screen.md 7절 "by slide", rawdev 2026-12-07). AI 가 MCP 의 show_on_screen 으로 페이지를 보이면 호스트의 띠가 보이고,
// 화면이 그 페이지로 넘어가 페이지 목록의 줄을 칠한다(페이지 둘레의 AI 색 테두리는 안쪽 문서의 닫힌 shadow 안이라 여기서는 넘어간 페이지와 목록의
// 줄과 띠로 본다). 그 페이지 안을 누르면 그대로, 화면의 다른 곳을 누르면 칠한 것과 띠가 함께 사라진다. 발표 미리보기 중에는 넘기지 않고
// 돌아올 때 넘긴다
const aiKey = await auth.issue(AI_ID);
let mcpSession = null;
let mcpNo = 0;
async function mcp(tool, args) {
  const headers = { authorization: `Bearer ${aiKey}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  if (!mcpSession) {
    const init = await fetch(`${server.url}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: (mcpNo += 1), method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'slides-check', version: '1' } } }) });
    mcpSession = init.headers.get('mcp-session-id');
    await init.text();
    await (await fetch(`${server.url}/mcp`, { method: 'POST', headers: { ...headers, 'mcp-session-id': mcpSession }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) })).text();
  }
  const j = await (await fetch(`${server.url}/mcp`, { method: 'POST', headers: { ...headers, 'mcp-session-id': mcpSession }, body: JSON.stringify({ jsonrpc: '2.0', id: (mcpNo += 1), method: 'tools/call', params: { name: tool, arguments: args } }) })).json();
  if (j.error) throw new Error(JSON.stringify(j.error));
  const text = j.result.content[0].text;
  return text.startsWith('{') ? JSON.parse(text) : { text };
}
const bandShown = () => main(`(() => { const b = document.getElementById('aiShowBand'); return b.hidden ? null : b.querySelector('.text').textContent; })()`);
const aiRows = () => plugin_(`[...document.querySelectorAll('li.ai-show[data-ai-show]')].map((x) => x.getAttribute('data-ai-show'))`);

await step('AI 가 보인 곳: 페이지를 보이면 띠가 보이고 화면이 그 페이지로 넘어가 목록의 줄을 칠한다. 그 페이지 안을 누르면 그대로다', async () => {
  const j = await screenJson();
  await clickPage(1);
  await waitFor(async () => (await visibleSlide()) === j.slides[0].id, '첫 페이지');
  const out = await mcp('show_on_screen', { document: doc, records: [j.slides[2].id], said: 'This page needs a picture' });
  assert.equal(out.ok, true, JSON.stringify(out));
  await waitFor(async () => (await bandShown()) === 'AI: This page needs a picture', '띠', 10000);
  await waitFor(async () => (await visibleSlide()) === j.slides[2].id, '셋째 페이지로 넘어감', 10000);
  await waitFor(async () => JSON.stringify(await aiRows()) === JSON.stringify([j.slides[2].id]), '목록의 칠한 줄', 10000);
  if (shots) {
    fs.mkdirSync(shots, { recursive: true });
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, 'slides-show.png'), Buffer.from(r.data, 'base64'));
  }
  // 페이지 안의 빈 곳을 누른다. 같은 페이지라 그대로다
  await clickInner({ x: 40, y: 40 });
  await sleep(500);
  assert.deepEqual(await aiRows(), [j.slides[2].id], '칠한 것이 남는다');
  assert.equal(await bandShown(), 'AI: This page needs a picture', '띠가 남는다');
});

await step('AI 가 보인 곳: 화면의 다른 곳(목록의 다른 페이지)을 누르면 칠한 것과 띠가 함께 사라진다', async () => {
  const j = await screenJson();
  await clickPage(1);
  await waitFor(async () => (await visibleSlide()) === j.slides[0].id, '첫 페이지');
  await waitFor(async () => (await aiRows()).length === 0, '칠한 줄이 사라짐', 5000);
  await waitFor(async () => (await bandShown()) === null, '띠가 닫힘', 5000);
});

await step('AI 가 보인 곳: 발표 미리보기 중에는 넘기지 않고, 고르기로 돌아오면 그 페이지로 넘어가 칠한다. 띠의 × 로 지운다', async () => {
  const j = await screenJson();
  await clickButton('Presentation preview');
  await waitFor(() => plugin_(`document.body.classList.contains('present')`), '발표 미리보기');
  // 같은 AI 의 1초 안의 부름은 앞의 것을 바꿀 뿐이라 조금 기다린다
  await sleep(1100);
  const out = await mcp('show_on_screen', { document: doc, records: [j.slides[3].id], said: 'Check the fourth page' });
  assert.equal(out.ok, true, JSON.stringify(out));
  await waitFor(async () => (await bandShown()) === 'AI: Check the fourth page', '띠', 10000);
  await sleep(500);
  assert.equal(await visibleSlide(), j.slides[0].id, '발표 중에는 넘기지 않는다');
  await key('Escape');
  await waitFor(() => plugin_(`!document.body.classList.contains('present')`), 'Esc 로 돌아옴');
  await waitFor(async () => (await visibleSlide()) === j.slides[3].id, '넷째 페이지로 넘어감', 10000);
  await waitFor(async () => JSON.stringify(await aiRows()) === JSON.stringify([j.slides[3].id]), '목록의 칠한 줄', 10000);
  const p = await main(`(() => { const r = document.querySelector('#aiShowBand [data-ai-show="close"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await clickAt(p);
  await waitFor(async () => (await bandShown()) === null, '띠가 닫힘', 5000);
  await waitFor(async () => (await aiRows()).length === 0, '칠한 줄이 사라짐', 5000);
  assert.equal(await visibleSlide(), j.slides[3].id, '지워도 보던 페이지는 그대로다');
});

await step('샘플을 보고 있을 때 AI 가 발표 자료를 처음 쓰면 화면이 발표 자료로 옮겨 간다(html-slides.md 18절)', async () => {
  // 빈 작업 하나만 있는 코어를 따로 켠다. 화면은 처음에 참고 샘플을 보인다
  const storage2 = await openStorage('sqlite::memory:');
  const auth2 = new Auth(storage2);
  await auth2.ensureDefaults();
  const key2 = await auth2.issue(HUMAN_ID);
  const engine2 = new Engine(storage2, runner, plugins);
  const made2 = await engine2.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: '빈 발표', plugin: 'aic.html-slides' });
  const server2 = await startCoreServer({ engine: engine2, auth: auth2, plugins, port: PORT + 3, language: 'en' });
  try {
    await send('Page.navigate', { url: `${server2.url}/#key=${key2}` });
    await waitFor(() => inner(`Boolean(document.querySelector('.aic-slide:not([hidden])'))`), '샘플이 보임', 15000);
    assert.equal(await plugin_(`Boolean(${findButton('Back to the deck')})`), false);
    const ai2 = { documentId: made2.documentId, participant: AI_ID, tool: { name: 'check' } };
    const base = await storage2.transaction(made2.documentId, async (tx) => (await tx.latestRevision()));
    const r = await engine2.apply(ai2, { requestId: 'ai-empty-1', base, steps: [{ op: 'deck.write', input: { title: 'T', lang: 'en', css: '', slides: ['<h1>AI wrote this</h1>'] } }] });
    assert.equal(r.ok, true, JSON.stringify(r));
    await waitFor(() => inner(`/AI wrote this/.test(document.querySelector('.aic-slide:not([hidden])')?.textContent ?? '')`), 'AI 가 쓴 발표 자료가 보임', 15000);
  } finally {
    await server2.close();
  }
});

await step('언어: capabilities 의 language 가 ko 이면 화면의 lang 과 보내는 칸, 주요 버튼이 한국어다', async () => {
  koServer = await startCoreServer({ engine, auth, plugins, port: PORT + 2, language: 'ko' });
  await send('Page.navigate', { url: `${koServer.url}/#key=${humanKey}` });
  await waitFor(() => plugin_(`document.documentElement.lang === 'ko'`), '플러그인 화면의 lang 이 ko', 15000);
  const got = await waitFor(() => plugin_(`(() => {
    const said = document.querySelector('#talkBar input[type=text]');
    const sendBtn = [...document.querySelectorAll('#talkBar button')].find((b) => b.textContent === 'AI 에게 보내기');
    if (!said || !sendBtn) return null;
    return { said: said.getAttribute('aria-label'), talk: document.getElementById('talkBar').getAttribute('aria-label'), end: document.getElementById('endShow').textContent,
      selects: document.querySelectorAll('#talkBar select').length, pick: [...document.querySelectorAll('#bar button')].map((b) => b.textContent).filter(Boolean), side: document.querySelector('#bar .icon-btn[aria-controls="side"]')?.getAttribute('aria-label') };
  })()`), '한국어 보내는 칸', 15000);
  assert.equal(got.said, '고른 곳에 대해 AI 에게 할 말');
  assert.equal(got.talk, '고른 것을 AI 에게 보내기');
  assert.equal(got.end, '발표 끝내기 (Esc)');
  assert.equal(got.selects, 0, '보내는 칸에 역할 메뉴가 없다(rawdev 2026-11-25)');
  assert.ok(got.pick.includes('고르기') && got.pick.includes('발표 미리보기'), JSON.stringify(got.pick));
  assert.equal(got.side, '편집 칸');
  // 편집 칸의 글도 한국어이고, 작업 내용인 샘플 이름은 그대로다
  assert.match(await sideText(), /페이지 \(5\)[\s\S]*소스 [\d,]+자/);
  assert.match(await sideText(), /발표 자료: Painting Landscapes with Light/);
});

if (shots) {
  fs.mkdirSync(shots, { recursive: true });
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, 'html-slides-core.png'), Buffer.from(shot.data, 'base64'));
}

for (const r of results) console.log(r);
if (problems.length) { console.log(`브라우저 오류 ${problems.length}개:\n${problems.join('\n')}`); process.exitCode = 1; }
// 브라우저에게 스스로 끝내라고 먼저 말한다. Windows 에서는 kill 만으로 Edge 가 남아, 다음 실행이 같은 포트의 옛 브라우저에 붙어 단계가 어긋난다(plugin-svg 724cf38 과 같다)
await Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]);
ws.close();
browser.kill();
await server.close();
if (koServer) await koServer.close();
await storage.close();
await sleep(300);
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch {}
process.exit(process.exitCode ?? 0);
