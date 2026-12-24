// HTML 발표의 예제(037 5.2절)를 실제 코어와 실제 호스트 화면으로 만든다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-html-slides/check/sample.make.mjs
// 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다). AI 의 조작은 MCP 의 apply_operation 과
// 같은 Engine.apply 를 부르고, 사람의 말은 AI 가 옮겨 적은 human_words 로 남긴다. 사람의 일은 모두 실제 호스트 화면을 눌러서 한다.
// 끝나면 aic export-sample 이 부르는 것과 같은 호스트 API(GET /api/documents/<작업 id>/sample, 사람 키)로 예제를 받아 쓴다.
// Edge 나 Chrome 이 필요하다(AIC_BROWSER).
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
const PORT = Number(process.env.AIC_PORT ?? 4481);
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
const made = await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: 'First-week lecture for new hires', plugin: 'aic.html-slides' });
const doc = made.documentId;
const ai = { documentId: doc, participant: AI_ID, tool: { name: 'check' } };
let reqNo = 0;
const latest = () => storage.transaction(doc, async (tx) => (await tx.latestRevision()));
/** AI 의 조작. words 는 AI 가 옮겨 적는 사람의 말(MCP 의 human_words), selection 은 원인이 된 선택 id 다. */
async function aiApply(steps, words = null, selection = null) {
  const r = await engine.apply(ai, { requestId: `ai-${(reqNo += 1)}`, base: await latest(), steps, ...(words ? { humanWords: words } : {}), ...(selection ? { selection } : {}) });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}
// 사람이 화면에서 고친 것은 AI 가 다음 조작을 보낼 때 합쳐진다. 그 전에는 사람의 보기에 다른 참여자의 변경을 얹어 화면과 같은 것을 읽는다
const human = { documentId: doc, participant: HUMAN_ID, tool: { name: 'check' } };
const screenJson = async () => { const r = await reads.readConcept(human, null, null, { forScreen: true }); return r.withOthers ?? r.body; };
/** n쪽 페이지의 요소 id. */
const idOf = async (n, key) => (await screenJson()).slides[n - 1].elements.find((e) => e.key === key).id;
const readSelection = async (id = null) => (await generations.readAnySelection(ai, id)).text;
const currentSelection = () => storage.transaction(doc, (tx) => tx.currentConceptSelection(HUMAN_ID));
// 화면 글을 영어로 고정한다. 데이터 폴더 없이 켠 코어는 언어를 고른 적이 없으면 한국어를 답한다(032 36절)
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
const clickButton = async (label) => clickAt(await pluginPoint(`[...document.querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(label)} || x.getAttribute('aria-label') === ${JSON.stringify(label)})`, `${label} 버튼`));
async function typeInto(aria, text) {
  await clickAt(await pluginPoint(`document.querySelector('[aria-label=${JSON.stringify(aria)}]')`, `${aria} 칸`));
  await send('Input.insertText', { text });
}
const boxes = (keys) => inner(`(() => { const o = {}; for (const k of ${JSON.stringify(keys)}) { const b = document.querySelector('[data-aic-key="' + k + '"]').getBoundingClientRect(); o[k] = { x: b.left, y: b.top, width: b.width, height: b.height, bottom: b.bottom }; } return o; })()`);
const sideText = () => plugin_(`document.getElementById('side').textContent`);
const drawnRev = () => main('drawnRev');
const waitDrawn = (rev) => waitFor(async () => (await drawnRev()) === rev && (await main(`renderedRevs.has(${JSON.stringify(rev)})`)), `화면이 ${rev} 를 그림`, 15000);
const redrawnAt = async () => (await currentSelection())?.redrawnAt ?? null;

const visibleSlide = () => inner(`document.querySelector('.aic-slide:not([hidden])')?.id ?? null`);
/** 옆 칸 페이지 목록의 n째를 누른다. 편집 칸이 닫혀 있으면 사람이 하듯 위쪽 줄의 [편집 칸] 을 눌러 먼저 연다. */
const clickPage = async (n) => {
  if (await plugin_(`document.getElementById('side').hidden`)) await clickButton('Edit panel');
  await clickAt(await pluginPoint(`document.querySelectorAll('.pages button.pick')[${n - 1}]`, `${n}쪽 버튼`));
};
const clickElement = async (id) => { const b = (await boxes([id]))[id]; await clickInner({ x: b.x + b.width / 2, y: b.y + b.height / 2 }); };
const setNewText = (text) => plugin_(`(() => { const i = document.querySelector('[aria-label="New text"]'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const slideIds = async () => (await screenJson()).deck.order;
const elementOf = async (slide, key) => (await screenJson()).slides.find((s) => s.id === slide).elements.find((e) => e.key === key).id;
/** 페이지에서 태그가 tag 인 첫 요소의 번호. 샘플의 이름이 겹쳐 새 번호를 받은 뒤 페이지에서 쓴다. */
const tagOf = async (slide, tag) => (await screenJson()).slides.find((s) => s.id === slide).elements.find((e) => e.tag === tag).id;
const log = (m) => console.log(m);

const out = process.argv[2] ?? path.join(pluginDir, 'samples', 'first-week-lecture.json');
try {
  await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });
  await waitDrawn(await latest());

  // 1. 사람이 두 샘플을 번갈아 보고, 고른 이유를 적어 화면에서 시작한다
  // 보는 화면 고르기는 위쪽 줄 맨 왼쪽의 접힌 메뉴 안에 있다
  await clickAt(await pluginPoint("document.querySelector('details.menu > summary')", '보는 화면 메뉴'));
  await clickButton('Dark keynote');
  await waitFor(async () => /Sample: Dark keynote/.test(await sideText()), 'Dark keynote 펼침');
  await clickAt(await pluginPoint("document.querySelector('details.menu > summary')", '보는 화면 메뉴'));
  await clickButton('Light lecture');
  await waitFor(async () => /Sample: Light lecture/.test(await sideText()), 'Light lecture 펼침');
  await typeInto('Reason for picking (optional)', 'The lecture has a lot of text, and the light one is easier to read');
  await clickButton('Start a deck from this sample');
  await waitFor(async () => /Pages \(4\)/.test(await sideText()), '페이지 넷');
  await waitDrawn(await latest());
  log('1. 사람이 Light lecture로 시작');

  // 2. AI 가 사람의 말대로 표지 문구를 고친다
  let [cover, list, picture, closing] = await slideIds();
  await aiApply([
    { op: 'text.set', input: { element: await elementOf(cover, 'title'), text: 'New hire training: your first week' } },
    { op: 'text.set', input: { element: await elementOf(cover, 'subtitle'), text: 'What you will do and who you will meet' } },
  ], 'Change the cover title to "New hire training: your first week" and the subtitle to "What you will do and who you will meet".');
  await waitDrawn(await latest());
  log('2. AI 가 표지 문구');

  // 3. AI 가 목록 페이지 뒤에 일정 페이지의 HTML 을 직접 쓴다(0.2.0, rawdev 2026-11-25). 샘플 CSS 의 클래스를 그대로 쓴다
  const planHtml = ['<div class="page list">', '  <h2 class="heading">First week schedule</h2>', '  <ul class="points">', '    <li>Monday: get your desk and accounts</li>', '    <li>Wednesday: meet the teams and have lunch</li>', '    <li>Friday: look back on the week</li>', '  </ul>', '</div>'].join('\n');
  await aiApply([{ op: 'slide.write', as: '$plan', input: { html: planHtml, after: list } }], 'After the list page, add a page with the first week schedule: Monday, desk and accounts; Wednesday, team introductions and lunch; Friday, a look back on the week.');
  const order = await slideIds();
  const plan = order[2];
  await waitDrawn(await latest());
  log('3. AI 가 일정 페이지');

  // 4. 사람이 표지의 제목과 부제 사이를 끌어 가리키고 말을 보낸다
  await clickPage(1);
  await waitFor(async () => (await visibleSlide()) === cover, '첫 페이지');
  const title = await elementOf(cover, 'title');
  const sub = await elementOf(cover, 'subtitle');
  const b = await boxes([title, sub]);
  const y = (b[title].bottom + b[sub].y) / 2;
  await dragInner({ x: b[title].x - 20, y: y - 2 }, { x: b[title].x + 200, y: y + 2 });
  await waitFor(async () => /Picked area \(page 1\)/.test(await sideText()), '가리킨 영역');
  await typeInto('What to tell the AI about the picked place', 'The title and the subtitle look too close. Add a little space between them.');
  await clickButton('Send to AI');
  const sel = await waitFor(currentSelection, '코어에 보관된 선택');
  const read = await readSelection();
  assert.match(read, /vertical gap between [^\n]*: [\d.]+ CSS px/);
  log('4. 사람이 간격을 가리켜 보냄');

  // 5. AI 가 그 선택을 원인으로 부제 위에 여백을 넣고, 다시 잰 값을 읽는다
  const at = await redrawnAt();
  await aiApply([{ op: 'style.set', input: { element: sub, property: 'margin-top', value: '40px' } }], null, sel.id);
  await waitDrawn(await latest());
  await waitFor(async () => { const r = await redrawnAt(); return r && r !== at; }, '새 다시 잰 값', 15000);
  assert.match(await readSelection(sel.id), /: [\d.]+ CSS px \(was /);
  log('5. AI 가 여백, 다시 잰 값');

  // 6. AI 가 마무리 페이지의 "처음으로" 링크를 일정 페이지로 가게 한다
  closing = (await slideIds()).at(-1);
  await aiApply([{ op: 'link.set', input: { element: await tagOf(closing, 'a'), target: plan } }], 'Make the "Back to start" link on the closing page go to the schedule page.');
  await waitDrawn(await latest());
  log('6. AI 가 링크 대상');

  // 7. 사람이 마무리 페이지 제목을 화면에서 직접 고친다
  await clickPage((await slideIds()).length);
  await waitFor(async () => (await visibleSlide()) === closing, '마무리 페이지');
  const endTitle = await tagOf(closing, 'h2');
  await clickElement(endTitle);
  await waitFor(async () => /Edit: h2 "Thank you"/.test(await sideText()), '마무리 제목을 가리킴');
  await setNewText('Questions are always welcome');
  await clickButton('Change text');
  await waitFor(async () => (await screenJson()).slides.at(-1).elements.find((e) => e.id === endTitle).original === 'Questions are always welcome', '사람이 고친 문구');
  await waitDrawn(await latest());
  log('7. 사람이 마무리 제목');

  // 8. AI 가 사람의 변경을 합친 뒤 사람이 HTML 파일로 저장한다
  await aiApply([], null);
  await waitDrawn(await latest());
  await clickButton('Save as HTML file');
  await waitFor(() => fs.existsSync(path.join(downloads, 'light-lecture-slides.html')), '내려받은 파일');
  log('8. 저장');

  const r = await (await fetch(`${server.url}/api/documents/${doc}/sample`, { headers: { authorization: `Bearer ${humanKey}` } })).json();
  assert.equal(r.ok, true, JSON.stringify(r));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const text = `${JSON.stringify(r.sample, null, 2)}\n`;
  fs.writeFileSync(out, text);
  log(`예제: ${out} (${[...text].length}자, revision ${r.sample.revisions.length}개)`);
  if (problems.length) { console.log(`브라우저 오류 ${problems.length}개:\n${problems.join('\n')}`); process.exitCode = 1; }
} catch (e) {
  console.error(`실패: ${e.stack ?? e.message}`);
  process.exitCode = 1;
} finally {
  // 브라우저에게 스스로 끝내라고 먼저 말한다. Windows 에서는 kill 만으로 Edge 가 남아, 다음 실행이 같은 포트의 옛 브라우저에 붙어 단계가 어긋난다(plugin-svg 724cf38 과 같다)
  await Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]);
  ws.close();
  browser.kill();
  await server.close();
  await storage.close();
  await sleep(300);
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
process.exit(process.exitCode ?? 0);
