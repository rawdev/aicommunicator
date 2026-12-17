// 실제 코어와 실제 호스트 화면으로 Code Viewer 화면에서 줄을 골라 AI 에게 보내 본다(순서도의 check/core.check.mjs 와 같은 방식). npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-code-viewer/check/core.check.mjs
// 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다. 포트는 AIC_PORT, 기본 4641. 브라우저는 그다음 번호).
// AI 의 조작과 read_selection 은 코어의 Engine 과 Generations 를 직접 부른다. 사람의 일은 모두 화면을 누르고 끌고 글자를 쳐서 한다.
// Edge 나 Chrome 이 필요하다(AIC_BROWSER). 화면 사진을 남기려면 AIC_SHOTS 에 폴더를 적는다. 브라우저 프로필은 AIC_CHECK_TMP(없으면 운영체제의
// 임시 폴더) 아래의 새 폴더에 두고 끝나면 지운다.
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
const PORT = Number(process.env.AIC_PORT ?? 4641);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(process.env.AIC_CHECK_TMP ?? os.tmpdir(), 'aic-code-viewer-core-'));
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
const made = await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: 'Code check', plugin: 'aic.code-viewer' });
const doc = made.documentId;
const ai = { documentId: doc, participant: AI_ID, tool: { name: 'check' } };
let reqNo = 0;
const latest = () => storage.transaction(doc, async (tx) => (await tx.latestRevision()));
async function aiApply(steps) {
  const r = await engine.apply(ai, { requestId: `ai-${(reqNo += 1)}`, base: await latest(), steps });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}
const readSelection = async () => (await generations.readAnySelection(ai, null)).text;
const currentSelection = () => storage.transaction(doc, (tx) => tx.currentConceptSelection(HUMAN_ID));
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
await send('Log.enable');
await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 950, deviceScaleFactor: 1, mobile: false });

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
const cvFrame = (expr) => inFrame((f) => /\/plugin\/aic\.code-viewer\/ui\//.test(f.url), expr);
const framePos = () => main(`(() => { const b = document.getElementById('view').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
// Ctrl 은 2, Shift 는 8(CDP 의 modifiers)
const MOD = { ctrl: 2, shift: 8 };
const mods = (m = []) => m.reduce((a, k) => a | MOD[k], 0);
async function clickAt(q, m = []) {
  const modifiers = mods(m);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, buttons: 0, modifiers });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: q.x, y: q.y, button: 'left', buttons: 1, clickCount: 1, modifiers });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: q.x, y: q.y, button: 'left', buttons: 0, clickCount: 1, modifiers });
  await sleep(150);
}
async function dragFromTo(a, b, m = []) {
  const modifiers = mods(m);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y, buttons: 0, modifiers });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', buttons: 1, clickCount: 1, modifiers });
  for (let i = 1; i <= 5; i += 1) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x + ((b.x - a.x) * i) / 5, y: a.y + ((b.y - a.y) * i) / 5, button: 'left', buttons: 1, modifiers });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', buttons: 0, clickCount: 1, modifiers });
  await sleep(200);
}
/** 화면 안 요소의 한 점(브라우저 창 좌표). fx, fy 는 요소 안의 비율, dx 는 왼쪽에서 더할 픽셀이다. */
async function point(selectorExpr, what, { fx = 0.5, fy = 0.5, dx = null } = {}) {
  const b = await waitFor(() => cvFrame(`(() => { const e = ${selectorExpr}; if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); if (!r.width) return null; return { x: ${dx === null ? `r.left + r.width * ${fx}` : `r.left + ${dx}`}, y: r.top + r.height * ${fy} }; })()`), what);
  const f = await framePos();
  return { x: f.x + b.x, y: f.y + b.y };
}
const rowExpr = (n) => `document.querySelectorAll('#code .row')[${n - 1}]`;
/** 줄 번호(줄의 왼쪽 칸)를 누른다. */
const lineNumber = (n) => point(rowExpr(n), `${n}번 줄 번호`, { dx: 12 });
/** 줄의 글 위 한 점. */
const lineText = (n, fx = 0.3) => point(`${rowExpr(n)}.firstElementChild`, `${n}번 줄 글`, { fx });
const pickedRows = () => cvFrame(`[...document.querySelectorAll('#code .row')].map((r, i) => r.classList.contains('picked') ? i + 1 : 0).filter(Boolean)`);
const chips = () => cvFrame(`[...document.querySelectorAll('#chips .chip-go')].map((b) => b.textContent)`);
const openSnippet = (id) => cvFrame(`(() => { const s = document.getElementById('snippets'); s.value = ${JSON.stringify(id)}; s.dispatchEvent(new Event('change')); return true; })()`);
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
async function say(text) {
  const q = await point(`document.getElementById('quickSaid')`, '위쪽 말할 칸');
  await clickAt(q);
  await send('Input.insertText', { text });
  await key('Enter');
  return waitFor(async () => { const s = await currentSelection(); return s && s.said === text ? s : null; }, '코어에 보관된 선택');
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

const LOGIN = Array.from({ length: 40 }, (_, i) => (i === 0 ? 'CREATE PROCEDURE dbo.usp_login @user nvarchar(50)' : i === 1 ? 'AS' : `  SELECT ${i + 1} AS step; -- line ${i + 1}`)).join('\r\n');
const MAIN = ['import db', '', 'def main():', '    db.call("dbo.usp_login", "rawuser")', '    print("done")', '', 'if __name__ == "__main__":', '    main()'].join('\n');

await step('AI 가 조각 둘을 넣으면 화면이 그린다', async () => {
  await aiApply([
    { op: 'snippet.add', input: { title: 'login.sql', source: LOGIN } },
    { op: 'snippet.add', input: { title: 'main.py', source: MAIN } },
  ]);
  await waitFor(async () => (await cvFrame(`document.querySelectorAll('#code .row').length`)) === 40, '40줄을 그림', 15000);
  assert.equal(await cvFrame(`document.getElementById('whole').hidden`), false, '조각 전체 버튼이 보인다');
});

await step('글을 끌면 닿은 줄 전체를 고르고, 보내지 않아도 AI 의 read_selection 이 고르기만 한 것으로 읽는다', async () => {
  const before = await currentSelection();
  await dragFromTo(await lineText(3, 0.4), await lineText(5, 0.2));
  await waitFor(async () => (await pickedRows()).join() === '3,4,5', '3~5번 줄이 골라짐');
  assert.deepEqual(await chips(), ['login.sql 3-5']);
  assert.equal(await cvFrame(`document.getElementById('quickTalk').hidden`), false);
  const text = await waitFor(async () => { const t = await readSelection(); return /Selected lines 3 to 5 of \(code1\) login\.sql \[sql\], 40 lines:/.test(t) ? t : null; }, '고르기만 한 것이 읽힘');
  assert.match(text, /Picked on screen now \(not sent\)/);
  assert.match(text, /3 \|   SELECT 3 AS step; -- line 3\n4 \|   SELECT 4 AS step; -- line 4\n5 \|   SELECT 5 AS step; -- line 5/);
  assert.deepEqual((await currentSelection())?.id, before?.id, '고르기만으로는 선택이 새로 보관되지 않는다');
  await photo('code-drag.png');
});

await step('줄 번호를 누르면 그 줄, Shift 와 누르면 범위, Ctrl 과 누르면 범위를 더한다', async () => {
  await clickAt(await lineNumber(10));
  await waitFor(async () => (await pickedRows()).join() === '10', '10번 줄');
  await clickAt(await lineNumber(12), ['shift']);
  await waitFor(async () => (await pickedRows()).join() === '10,11,12', '10~12번 줄');
  await clickAt(await lineNumber(20), ['ctrl']);
  await waitFor(async () => (await pickedRows()).join() === '10,11,12,20', '20번 줄을 더함');
  assert.deepEqual(await chips(), ['login.sql 10-12', 'login.sql 20']);
});

await step('다른 조각으로 옮겨도 고른 것이 남고, Ctrl 로 그 조각의 줄을 더해 두 조각의 범위를 한 번에 보내며, read_selection 이 범위마다 줄과 말을 설명한다', async () => {
  await openSnippet('code2');
  await waitFor(async () => (await cvFrame(`document.querySelectorAll('#code .row').length`)) === 8, 'main.py 를 그림');
  // The top-left box covers the first rows while something is selected, so this drag uses lower lines
  await dragFromTo(await lineText(5, 0.3), await lineText(7, 0.6), ['ctrl']);
  await waitFor(async () => (await chips()).join() === 'login.sql 10-12,login.sql 20,main.py 5-7', '세 범위');
  await photo('code-multi.png');
  const sel = await say('How does main reach these lines?');
  assert.deepEqual(sel.records, ['code1', 'code2']);
  const text = await readSelection();
  assert.match(text, /How does main reach these lines\?/);
  assert.match(text, /Selected lines 10 to 12 of \(code1\) login\.sql \[sql\], 40 lines:\n10 \|   SELECT 10 AS step; -- line 10\n11 \|[^\n]*\n12 \|[^\n]*\nSelected line 20 of \(code1\) login\.sql \[sql\], 40 lines:\n20 \|   SELECT 20 AS step; -- line 20\nSelected lines 5 to 7 of \(code2\) main\.py \[python\], 8 lines:\n5 \|     print\("done"\)\n6 \| \n7 \| if __name__ == "__main__":/);
  assert.match(text, /3 ranges are selected/);
  await waitFor(async () => (await cvFrame(`document.getElementById('quickSaid').value`)) === '', '보낸 뒤 칸이 비워짐');
});

await step('칩을 누르면 그 조각으로 옮기고, x 는 그 범위를 빼며, Esc 는 모두 푼다', async () => {
  await clickAt(await point(`[...document.querySelectorAll('#chips .chip-go')].find((b) => b.textContent === 'login.sql 20')`, '칩'));
  await waitFor(async () => (await cvFrame(`document.getElementById('snippets').value`)) === 'code1', 'login.sql 로 옮김');
  await waitFor(async () => (await pickedRows()).join() === '10,11,12,20', 'login.sql 의 고른 줄');
  await clickAt(await point(`document.querySelectorAll('#chips .chip-x')[0]`, '첫 칩의 x'));
  await waitFor(async () => (await chips()).join() === 'login.sql 20,main.py 5-7', '첫 범위를 뺌');
  await key('Escape');
  await waitFor(async () => (await chips()).length === 0 && (await pickedRows()).length === 0, 'Esc 로 모두 풂');
  assert.equal(await cvFrame(`document.getElementById('quickTalk').hidden`), true);
});

await step('조각 전체 버튼으로 login.sql 전체를, main.py 에서 한 줄을 골라 함께 보내면 read_selection 이 둘 다 설명한다', async () => {
  await clickAt(await point(`document.getElementById('whole')`, '조각 전체 버튼'));
  await waitFor(async () => (await chips()).join() === 'login.sql (whole)', '조각 전체 칩');
  assert.equal(await cvFrame(`document.getElementById('whole').getAttribute('aria-pressed')`), 'true');
  assert.equal((await pickedRows()).length, 40);
  await openSnippet('code2');
  await waitFor(async () => (await cvFrame(`document.querySelectorAll('#code .row').length`)) === 8, 'main.py 를 그림');
  await clickAt(await lineNumber(4), ['ctrl']);
  await waitFor(async () => (await chips()).join() === 'login.sql (whole),main.py 4', '조각 전체와 한 줄');
  await photo('code-whole.png');
  const sel = await say('Does main call this procedure correctly?');
  assert.deepEqual(sel.records, ['code1', 'code2']);
  const text = await readSelection();
  assert.match(text, /Selected the whole snippet \(code1\) login\.sql \[sql\], 40 lines:\n 1 \| CREATE PROCEDURE dbo\.usp_login @user nvarchar\(50\)\n 2 \| AS\n/);
  assert.match(text, /40 \|   SELECT 40 AS step; -- line 40\nSelected line 4 of \(code2\) main\.py \[python\], 8 lines:\n4 \|     db\.call\("dbo\.usp_login", "rawuser"\)/);
});

if (shots) {
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await photo('code-whole-dark.png');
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
