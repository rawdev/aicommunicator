// 실제 코어와 실제 호스트 화면으로 HTML 디자인 화면의 버튼을 눌러 html-design.md 7절 기준을 끝까지 돌려 본다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-html-design/check/core.check.mjs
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

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.AIC_PORT ?? 4461);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-html-design-core-'));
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
const made = await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: '디자인 확인', plugin: 'aic.html-design' });
const doc = made.documentId;
const ai = { documentId: doc, participant: AI_ID, tool: { name: 'check' } };
let reqNo = 0;
const latest = () => storage.transaction(doc, async (tx) => (await tx.latestRevision()));
async function aiApply(steps) {
  const r = await engine.apply(ai, { requestId: `ai-${(reqNo += 1)}`, base: await latest(), steps });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}
await aiApply([{ op: 'page.write', input: { sample: 'photo-first', reason: '사진이 먼저 보인다' } }]);
const idOf = async (key) => (await reads.readConcept(ai, null, null, { forScreen: true })).body.elements.find((e) => e.key === key).id;
// 0.3.0: 선택이 걸친 record 는 요소가 든 덩어리다
const blockOf = async (key) => (await reads.readConcept(ai, null, null, { forScreen: true })).body.elements.find((e) => e.key === key).block;
const readSelection = async (id = null) => (await generations.readAnySelection(ai, id)).text;
const currentSelection = () => storage.transaction(doc, (tx) => tx.currentConceptSelection(HUMAN_ID));
// 데이터 폴더 없이 켠 코어는 언어를 고른 적이 없으면 한국어를 알리므로, 영어 글을 보는 아래 단계를 위해 영어로 정한다.
// 한국어 화면은 맨 끝 단계에서 한국어로 켠 코어를 따로 열어 본다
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
const plugin_ = (expr) => inFrame((f) => /\/plugins\/aic\.html-design\//.test(f.url) || /plugin-html-design|html-design/.test(f.url), expr);
const inner = (expr) => inFrame((f) => f.url === 'about:srcdoc', expr);
const framePos = () => main(`(() => { const b = document.getElementById('view').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
async function toPage(p) {
  const f = await framePos();
  const fr = await plugin_(`(() => { const e = document.getElementById('frame'); e.scrollIntoView({ block: 'nearest' }); const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, scale: b.width / e.offsetWidth }; })()`);
  return { x: f.x + fr.x + p.x * fr.scale, y: f.y + fr.y + p.y * fr.scale };
}
const mouse = (type, p) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
async function clickAt(q) { await mouse('mouseMoved', q); await mouse('mousePressed', q); await mouse('mouseReleased', q); }
const clickInner = async (p) => clickAt(await toPage(p));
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

await step('기준 1: 작업본을 그리고, 호스트가 선택과 저장 기능을 밝힌다', async () => {
  await waitDrawn(await latest());
  const caps = await main('METHODS.capabilities()');
  assert.equal(caps.conceptSelection, true);
  assert.deepEqual(caps.output, ['html', 'svg']);
  assert.match(await sideText(), /Photo first \(photo-first\) version 2[\s\S]*사진이 먼저 보인다/);
  await pluginPoint(findButton('Save as HTML file'), '켜진 저장 버튼');
});

const [cta, aboutCta, title, caption, hero] = [await idOf('cta'), await idOf('about-cta'), await idOf('title'), await idOf('caption'), await idOf('hero')];

await step('기준 2: 버튼을 눌러 "이 문구만 바꿔" 를 보내면 AI 가 같은 문구의 다른 버튼과 구분해 읽는다', async () => {
  const b = (await boxes(['cta'])).cta;
  await clickInner({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
  await waitFor(async () => /Picked element[\s\S]*a "See more" \(cta\)/.test(await sideText()), '가리킨 요소');
  // 보내기 전에도 AI 는 고른 것을 read_selection 으로 읽는다(032 30절 11번). 선택 id 는 없고 보내면 사라진다
  // AI 가 읽는 글은 영어다(concept.ts 의 PICK_LABEL)
  const picked = await waitFor(async () => { const t = await readSelection(); return /Picked on screen now \(not sent\)/.test(t) ? t : null; }, '고른 것을 AI 가 읽음');
  assert.match(picked, /Pointed element: \[cta\] a "See more", text at that time "See more"/);
  await typeInto('Message to the AI about what you picked', '이 문구만 바꿔');
  await clickButton('Send to AI');
  const sel = await waitFor(currentSelection, '코어에 보관된 선택').catch(async (e) => { throw new Error(`${e.message}; 화면 알림: ${await plugin_("document.getElementById('toast').textContent")}; 말 칸: ${await plugin_("document.querySelector('[aria-label=\"Message to the AI about what you picked\"]')?.value")}; 보낸 부름: ${await main('JSON.stringify(window.__calls ?? null)')}`); });
  assert.equal(sel.said, '이 문구만 바꿔');
  assert.deepEqual(sel.records, [await blockOf('cta')]);
  const text = await readSelection();
  assert.match(text, /Pointed element: \[cta\] a "See more", text at that time "See more"/);
  assert.match(text, /Other elements with the same text: \[about-cta\] a "See more"\. To change only this element, send the operation to cta only/);
  assert.match(text, /Measured values: none yet/);
  assert.match(text, /No redrawn values/);
  assert.match(await main('document.body.innerText'), /지금 선택|sel/);
});

await step('기준 2: AI 가 그 버튼만 고치면 화면이 다시 그리고 같은 id 를 다시 재며, 다른 버튼은 그대로다', async () => {
  await aiApply([{ op: 'text.set', input: { element: cta, text: '작품 보러 가기' } }]);
  await waitDrawn(await latest());
  await waitFor(redrawnAt, '다시 잰 값 보관', 15000);
  const t = await inner(`[document.querySelector('[data-aic-key=cta]').textContent, document.querySelector('[data-aic-key=about-cta]').textContent]`);
  assert.deepEqual(t, ['작품 보러 가기', 'See more']);
  const text = await readSelection();
  assert.match(text, new RegExp(`Redrawn values: base ${await latest()}`));
  assert.match(text, new RegExp(`Text now: "작품 보러 가기"`));
  assert.match(text, /\[cta\] a "작품 보러 가기": x [\d.]+, y [\d.]+, [\d.]+×[\d.]+, 1 line/);
});

await step('기준 2: 미리보기에서는 그 버튼이 원래 동작(소개로 이동)을 한다', async () => {
  await inner('(window.scrollTo(0, 0), true)');
  await clickButton('Preview');
  await sleep(200);
  const b = (await boxes(['cta'])).cta;
  await clickInner({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
  // 소개 구역까지 스크롤되고, 안쪽 문서는 다른 주소로 옮겨 가지 않는다(srcdoc 링크가 frame-src 에 막히던 것).
  // 소개 아래 내용이 짧아 맨 위까지는 오지 못하므로 스크롤되어 보이는지만 본다
  await waitFor(() => inner(`(() => { const t = document.getElementById('about').getBoundingClientRect(); return scrollY > 200 && t.top >= 0 && t.top < innerHeight - 100; })()`), '소개로 이동');
  assert.equal(await inner('location.href'), 'about:srcdoc');
});
await (async () => { try { await clickButton('Pick'); await inner('(window.scrollTo(0, 0), true)'); } catch {} })();

let gapAtSelection = null;
await step('기준 3: 제목과 사진 설명 사이를 끌어 "모바일에서 여기만 줄여" 를 보내면 AI 가 당시 간격과 이웃을 읽는다', async () => {
  await inner('window.scrollTo(0, 0)');
  await sleep(200);
  const b = await boxes(['caption', 'title']);
  const y = (b.caption.bottom + b.title.y) / 2;
  await dragInner({ x: 40, y: y - 3 }, { x: 300, y: y + 3 });
  await waitFor(async () => /Picked area/.test(await sideText()), '가리킨 영역');
  await typeInto('Message to the AI about what you picked', '모바일에서 여기만 줄여');
  const before = (await currentSelection())?.id;
  await clickButton('Send to AI');
  const sel = await waitFor(async () => { const s = await currentSelection(); return s && s.id !== before ? s : null; }, '새 선택');
  assert.deepEqual([...sel.records].sort(), [...new Set([await blockOf('caption'), await blockOf('title')])].sort());
  const text = await readSelection();
  const m = /Two adjacent elements: vertical gap between \[caption\] figcaption "[^"]*" and \[title\] h1 "[^"]*": ([\d.]+) CSS px/.exec(text);
  assert.ok(m, text);
  gapAtSelection = Number(m[1]);
  assert.ok(Math.abs(gapAtSelection - (b.title.y - b.caption.bottom)) < 0.6);
  assert.match(text, /width 390×760 \(document width \d+\)/);
});

await step('기준 3: AI 가 모바일에서만 줄이면 다시 그린 간격을 읽고, 당시 기록과 데스크톱 표현은 그대로다', async () => {
  const at = await redrawnAt();
  await aiApply([{ op: 'style.set', input: { element: hero, property: 'min-height', value: '0', media: 'mobile' } }]);
  await waitDrawn(await latest());
  await waitFor(async () => { const r = await redrawnAt(); return r && r !== at; }, '새 다시 잰 값', 15000);
  const text = await readSelection();
  const m = new RegExp(`vertical gap between [^\\n]*: ([\\d.]+) CSS px \\(was ${gapAtSelection}\\)`).exec(text);
  assert.ok(m, text);
  const now = Number(m[1]);
  assert.ok(now < gapAtSelection, `${gapAtSelection} 에서 ${now}`);
  assert.match(text, new RegExp(`Two adjacent elements: vertical gap between .*: ${gapAtSelection} CSS px`), '당시 기록은 그대로');
  // 데스크톱 폭으로 바꾸면 원래 표현이고, 비교 조건이 달라졌다고 읽힌다
  await clickButton('Desktop 1280');
  // 폭을 바꾸면 안쪽 문서를 새로 그린다. 다 그려질 때까지 기다린다
  await waitFor(() => inner(`innerWidth === 1280 && document.readyState === 'complete' && !!document.querySelector('[data-aic-key=hero]')`), '데스크톱 폭');
  await sleep(300);
  const desk = `(() => { const q = (k) => document.querySelector('[data-aic-key=' + k + ']').getBoundingClientRect(); return { hero: q('hero').height, title: q('title').top, caption: q('caption').bottom, font: getComputedStyle(document.querySelector('[data-aic-key=title]')).fontSize }; })()`;
  const d = await inner(desk);
  // 같은 폭에서 원래 샘플과 견준다. 모바일 한정 변경이라 데스크톱 값이 같아야 한다
  await clickButton('Reference: Photo first');
  await waitFor(() => inner(`innerWidth === 1280 && document.readyState === 'complete' && !!document.querySelector('[data-aic-key=hero]')`), '참고 샘플');
  await sleep(300);
  const original = await inner(desk);
  assert.deepEqual(d, original);
  assert.equal(d.font, '48px');
  await clickButton('Working copy');
  await waitFor(() => inner(`innerWidth === 1280 && document.readyState === 'complete' && !!document.querySelector('[data-aic-key=hero]')`), '작업본');
  await waitFor(async () => /The conditions changed: width 390×760 to 1280×800/.test(await readSelection()), '데스크톱 비교 조건', 15000);
  await clickButton('Mobile 390');
  await waitFor(() => inner(`innerWidth === 390 && document.readyState === 'complete' && !!document.querySelector('[data-aic-key=hero]')`), '모바일 폭');
});

await step('기준 3: 화면을 닫은 뒤 AI 가 고치면 새 측정값이 없다고 읽힌다', async () => {
  await send('Page.navigate', { url: 'about:blank' });
  await sleep(500);
  const at = await redrawnAt();
  await aiApply([{ op: 'style.set', input: { element: title, property: 'margin-top', value: '0', media: 'mobile' } }]);
  await sleep(800);
  assert.equal(await redrawnAt(), at, '닫힌 화면은 다시 재지 않는다');
  const text = await readSelection();
  assert.match(text, new RegExp(`Measured values: received at ${at.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  // 코어가 지금 기준(current)을 넘기므로 플러그인이 옛 값이라고 적는다(html-design.md 8.4절, 032 30절 3번)
  const old = /Redrawn values: base (h\d+)/.exec(text)?.[1];
  assert.ok(old, text);
  const now = await latest();
  assert.notEqual(old, now);
  assert.match(text, new RegExp(`These values are for base ${old}\\. The screen has not redrawn the current base ${now} yet \\(waiting for measurement\\)`));
});

let innerMobile = null;
let savedBytes = null;
let outputId = null;
await step('기준 4: 저장하면 같은 revision 의 파일을 내려받고, 네트워크 없이 열어 화면과 같다', async () => {
  await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });
  await waitDrawn(await latest());
  await sleep(300);
  innerMobile = await inner(`(() => { window.scrollTo(0, 0); const t = document.querySelector('[data-aic-key=title]'); const r = document.createRange(); r.selectNodeContents(t); const tops = new Set([...r.getClientRects()].map((b) => Math.round(b.top))); const h = document.querySelector('[data-aic-key=header]').getBoundingClientRect(); const c = document.querySelector('[data-aic-key=caption]').getBoundingClientRect(); return { lines: tops.size, font: getComputedStyle(t).fontSize, header: h.top, headerH: h.height, hero: document.querySelector('[data-aic-key=hero]').getBoundingClientRect().height, gap: Math.round((t.getBoundingClientRect().top - c.bottom) * 10) / 10, cta: document.querySelector('[data-aic-key=cta]').textContent }; })()`);
  await clickButton('Save as HTML file');
  const file = path.join(downloads, 'photo-first.html');
  await waitFor(() => fs.existsSync(file) && fs.statSync(file).size > 0, '내려받은 파일');
  await sleep(300);
  savedBytes = fs.readFileSync(file, 'utf8');
  const outputs = await storage.transaction(doc, (tx) => tx.outputs());
  assert.equal(outputs.length, 1);
  outputId = outputs[0].id;
  const fromCore = await (await fetch(`${server.url}/api/documents/${doc}/outputs/${outputId}/file`, { headers: { authorization: `Bearer ${humanKey}` } })).text();
  assert.equal(savedBytes, fromCore, '내려받은 바이트와 보관한 바이트가 같다');
  assert.match(savedBytes, new RegExp(`revision ${await latest()}`));
  assert.doesNotMatch(savedBytes, /<script|data-aic-overlay|asset:/);
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Network.enable', {}, sessionId);
  await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 }, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 760, deviceScaleFactor: 1, mobile: false }, sessionId);
  await send('Page.navigate', { url: `file:///${file.replace(/\\/g, '/')}` }, sessionId);
  await sleep(800);
  const r = await send('Runtime.evaluate', { returnByValue: true, expression: `(() => { const t = document.querySelector('[data-aic-key=title]'); const r = document.createRange(); r.selectNodeContents(t); const tops = new Set([...r.getClientRects()].map((b) => Math.round(b.top))); const h = document.querySelector('[data-aic-key=header]').getBoundingClientRect(); const c = document.querySelector('[data-aic-key=caption]').getBoundingClientRect(); const gap = Math.round((t.getBoundingClientRect().top - c.bottom) * 10) / 10; const hero = document.querySelector('[data-aic-key=hero]').getBoundingClientRect().height; const img = document.querySelector('[data-aic-key=photo]').naturalWidth; return { lines: tops.size, font: getComputedStyle(t).fontSize, header: h.top, headerH: h.height, hero, gap, cta: document.querySelector('[data-aic-key=cta]').textContent, img }; })()` }, sessionId);
  const { img, ...same } = r.result.value;
  assert.ok(img > 0, '그림이 파일 안에 있다');
  assert.deepEqual(same, innerMobile);
  await send('Target.closeTarget', { targetId });
});

await step('기준 4: 작업본을 다시 고쳐도 앞서 보관한 결과물에서 같은 파일을 내보낸다', async () => {
  await aiApply([{ op: 'text.set', input: { element: cta, text: '전시 보기' } }]);
  await waitDrawn(await latest());
  const again = await (await fetch(`${server.url}/api/documents/${doc}/outputs/${outputId}/file`, { headers: { authorization: `Bearer ${humanKey}` } })).text();
  assert.equal(again, savedBytes);
  assert.match(again, /작품 보러 가기/);
});

await step('선택 설명의 상태: 사람이 제목을 고친 직후 그 제목을 가리켜 보내면, AI 가 합치기 전이라도 사람 화면과 같은 상태로 읽는다(032 30절 3번, rawdev 2026-11-18)', async () => {
  const clickTitle = async () => { await inner('window.scrollTo(0, 0)'); await sleep(200); const b = (await boxes(['title'])).title; await clickInner({ x: b.x + b.width / 2, y: b.y + b.height / 2 }); };
  await clickTitle();
  await waitFor(async () => /Edit: h1 "[^"]*" \(title\)/.test(await sideText()), '제목을 가리킴');
  // 사람이 화면에서 제목을 고친다. AI 는 아직 조작을 보내지 않아 자기 상태에는 옛 문구가 있다
  await plugin_(`(() => { const i = document.querySelector('[aria-label="New text"]'); i.value = '사람이 고친 제목'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await clickButton('Change text');
  await waitFor(() => inner(`document.querySelector('[data-aic-key=title]').textContent === '사람이 고친 제목'`), '고친 제목을 그림');
  const humanRev = await latest();
  await waitDrawn(humanRev);
  const mine = (await reads.readConcept(ai, null, null, { forScreen: true })).body.elements.find((e) => e.id === title);
  assert.notEqual(mine.original, '사람이 고친 제목', 'AI 의 상태에는 아직 옛 문구다');
  // 사람은 고친 화면을 보고 그 제목을 다시 가리켜 보낸다
  await clickTitle();
  await typeInto('Message to the AI about what you picked', '이 제목을 더 짧게');
  const prev = (await currentSelection())?.id;
  await clickButton('Send to AI');
  const sel = await waitFor(async () => { const s = await currentSelection(); return s && s.id !== prev ? s : null; }, '새 선택');
  const text = await readSelection();
  assert.match(text, /Pointed element: \[title\] h1 "사람이 고친 제목", text at that time "사람이 고친 제목"/);
  // AI 자기 상태로 설명하면 지금 문구가 옛 것이라 다르다고 나온다
  assert.doesNotMatch(text, /Text now:/);
  assert.match(text, new RegExp(`Described state: same as the person's screen\\. Changes by other participants not yet in the shared history \\(${humanRev}\\) were laid on top`));
  // AI 가 응답의 기준으로 고치면 사람의 변경이 합쳐지고, 그 뒤의 설명에는 얹은 변경이 없다
  await aiApply([{ op: 'text.set', input: { element: title, text: '짧은 제목' } }]);
  await waitDrawn(await latest());
  const after = await readSelection(sel.id);
  assert.doesNotMatch(after, /Described state:/);
  assert.match(after, /Text now: "짧은 제목"/);
});

// 화면 사진은 작업 화면이 열려 있을 때 찍는다. 아래 언어 단계는 끝에 about:blank 로 옮기는데, 그 뒤에 찍으면 빈 화면이고 브라우저가
// "Not attached to an active page" 로 거절해 결과를 적기 전에 스크립트가 멈췄다
if (shots) {
  fs.mkdirSync(shots, { recursive: true });
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, 'html-design-core.png'), Buffer.from(shot.data, 'base64'));
}

// AI 가 보인 곳(draft_ai_show_on_screen.md 7절, rawdev 2026-12-07). AI 가 MCP 의 show_on_screen 으로 덩어리를 보이면 호스트의 띠가 보이고, 화면이
// 그 덩어리의 맨 바깥 요소를 AI 색으로 칠하고 첫 요소로 안쪽 문서를 옮긴다. 칠한 요소 안을 누르면 그대로, 다른 요소를 누르면 칠한 것과 띠가
// 함께 사라진다. 띠의 × 도 지운다. 칠한 네모는 안쪽 문서의 닫힌 shadow 안이라 여기서는 덩어리 목록의 줄과 옮긴 곳과 띠로 본다
const aiKey = await auth.issue(AI_ID);
let mcpSession = null;
let mcpNo = 0;
async function mcp(tool, args) {
  const headers = { authorization: `Bearer ${aiKey}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  if (!mcpSession) {
    const init = await fetch(`${server.url}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: (mcpNo += 1), method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'design-check', version: '1' } } }) });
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

await step('AI 가 보인 곳: 덩어리를 보이면 띠가 보이고, 덩어리 목록의 그 줄을 칠하며, 안쪽 문서를 그 덩어리의 첫 요소로 옮긴다', async () => {
  await (async () => { try { await clickButton('Pick'); } catch {} })();
  await inner('(window.scrollTo(0, 0), true)');
  // 페이지의 맨 아래 덩어리를 보인다. 위에 있으면 옮기지 않아도 보여서 옮긴 것을 알 수 없다
  const els = (await reads.readConcept(ai, null, null, { forScreen: true })).body.elements;
  const target = els.filter((e) => !e.parent).at(-1).block;
  const first = els.find((e) => !e.parent && e.block === target).key;
  const out = await mcp('show_on_screen', { document: doc, records: [target], said: 'Look at the last part of the page' });
  assert.equal(out.ok, true, JSON.stringify(out));
  // 앞 단계에서 화면을 닫았다 다시 열어 알림 연결이 하나 더 남아 있을 수 있다
  assert.ok(out.shown >= 1, `사람의 화면이 받는다(${out.shown})`);
  await waitFor(async () => (await bandShown()) === 'AI: Look at the last part of the page', '띠', 10000);
  await waitFor(async () => JSON.stringify(await aiRows()) === JSON.stringify([target]), '덩어리 목록의 칠한 줄', 10000);
  await waitFor(() => inner(`(() => { const r = document.querySelector('[data-aic-key=${JSON.stringify(first)}]').getBoundingClientRect(); return scrollY > 0 && r.bottom > 0 && r.top < innerHeight; })()`), '안쪽 문서가 그 요소로 옮김', 10000);
  if (shots) await send('Page.captureScreenshot', { format: 'png' }).then((r) => fs.writeFileSync(path.join(shots, 'design-show.png'), Buffer.from(r.data, 'base64')));
  globalThis.showTarget = { target, first };
});

await step('AI 가 보인 곳: 칠한 요소 안을 누르면 그대로이고, 다른 요소를 누르면 칠한 것과 띠가 함께 사라진다', async () => {
  const { target, first } = globalThis.showTarget;
  // 요소가 안쪽 화면보다 클 수 있고, 위에 붙은 머리글이 그 위를 덮을 수 있다. 그 요소 안으로 잡히는 보이는 점을 찾아 누른다
  const at = await inner(`(() => {
    const want = ${JSON.stringify(first)};
    const r = document.querySelector('[data-aic-key="' + want + '"]').getBoundingClientRect();
    for (let y = Math.max(r.top, 0) + 10; y < Math.min(r.bottom, innerHeight) - 5; y += 20) for (let x = r.left + 10; x < r.right - 5; x += 40) {
      for (let e = document.elementFromPoint(x, y)?.closest('[data-aic-key]'); e; e = e.parentElement?.closest('[data-aic-key]')) if (e.getAttribute('data-aic-key') === want) return { x, y };
    }
    return null;
  })()`);
  assert.ok(at, `${first} 안의 보이는 점이 없다`);
  await clickInner(at);
  await sleep(500);
  assert.deepEqual(await aiRows(), [target], '칠한 것이 남는다');
  assert.equal(await bandShown(), 'AI: Look at the last part of the page', '띠가 남는다');
  // 보인 덩어리 밖의 요소(위에 붙은 머리글 같은 다른 덩어리)를 누른다
  const outside = await inner(`(() => {
    const want = ${JSON.stringify(first)};
    for (let y = 10; y < innerHeight - 5; y += 20) for (let x = 10; x < innerWidth - 5; x += 40) {
      const keys = [];
      for (let e = document.elementFromPoint(x, y)?.closest('[data-aic-key]'); e; e = e.parentElement?.closest('[data-aic-key]')) keys.push(e.getAttribute('data-aic-key'));
      if (keys.length && !keys.includes(want)) return { x, y, keys };
    }
    return null;
  })()`);
  assert.ok(outside, '보인 덩어리 밖의 요소가 보이지 않는다');
  await clickInner(outside);
  await waitFor(async () => (await aiRows()).length === 0, '칠한 줄이 사라짐', 5000);
  await waitFor(async () => (await bandShown()) === null, '띠가 닫힘', 5000);
});

await step('AI 가 보인 곳: 띠의 × 를 누르면 화면의 칠한 것도 지운다', async () => {
  const { target } = globalThis.showTarget;
  // 같은 AI 의 1초 안의 부름은 앞의 것을 바꿀 뿐이라 조금 기다린다
  await sleep(1100);
  const out = await mcp('show_on_screen', { document: doc, records: [target], said: 'One more look' });
  assert.equal(out.ok, true, JSON.stringify(out));
  await waitFor(async () => (await bandShown()) === 'AI: One more look', '새 띠', 10000);
  await waitFor(async () => (await aiRows()).length === 1, '칠한 줄', 10000);
  const p = await main(`(() => { const r = document.querySelector('#aiShowBand [data-ai-show="close"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await clickAt(p);
  await waitFor(async () => (await bandShown()) === null, '띠가 닫힘', 5000);
  await waitFor(async () => (await aiRows()).length === 0, '칠한 줄이 사라짐', 5000);
});

await step('언어: 한국어로 켠 코어에서는 화면의 lang 이 ko 이고 보내는 칸과 주요 버튼이 한국어다. 샘플의 글은 그대로다(plugin-guide.md 4.4절)', async () => {
  const ko = await startCoreServer({ engine, auth, plugins, port: PORT + 2, language: 'ko' });
  try {
    await send('Page.navigate', { url: `${ko.url}/#key=${humanKey}` });
    await waitFor(() => plugin_(`document.documentElement.lang === 'ko' && Boolean(document.querySelector('#bar button'))`), '한국어 화면');
    const seen = await plugin_(`(() => ({
      title: document.title,
      talk: document.getElementById('talkBar').getAttribute('aria-label'),
      said: document.querySelector('#talkBar input[type=text]')?.getAttribute('aria-label') ?? null,
      send: [...document.querySelectorAll('#talkBar button')].map((b) => b.textContent),
      selects: document.querySelectorAll('#talkBar select').length,
      bar: [...document.querySelectorAll('#bar button')].map((b) => b.textContent || b.getAttribute('aria-label')),
    }))()`);
    assert.equal(seen.title, 'HTML 디자인');
    assert.equal(seen.talk, '고른 것을 AI 에게 보내기');
    assert.equal(seen.said, '고른 곳에 대해 AI 에게 할 말');
    assert.ok(seen.send.includes('AI 에게 보내기'), JSON.stringify(seen.send));
    assert.equal(seen.selects, 0, '보내는 칸에 역할 메뉴가 없다(rawdev 2026-11-25)');
    for (const name of ['고르기', '미리보기', '모바일 390', '데스크톱 1280', 'HTML 파일로 저장', '편집 칸']) assert.ok(seen.bar.includes(name), `${name}: ${JSON.stringify(seen.bar)}`);
    assert.match(await inner(`document.querySelector('[data-aic-key=cta]').textContent`), /전시 보기/, '작업 내용은 그대로다');
  } finally {
    await send('Page.navigate', { url: 'about:blank' }).catch(() => {});
    await ko.close();
  }
});

for (const r of results) console.log(r);
if (problems.length) { console.log(`브라우저 오류 ${problems.length}개:\n${problems.join('\n')}`); process.exitCode = 1; }
// 브라우저에게 스스로 끝내라고 먼저 말한다. Windows 에서는 kill 만으로 Edge 가 남아, 다음 실행이 같은 포트의 옛 브라우저에 붙어 단계가 어긋난다(plugin-svg 724cf38 과 같다)
await Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]);
ws.close();
browser.kill();
await server.close();
await storage.close();
await sleep(300);
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch {}
process.exit(process.exitCode ?? 0);
