// 실제 코어와 실제 호스트 화면으로 로그 화면을 눌러 본다. 사람이 파일을 열고(고르는 창, 끌어다 놓기), AI 가 add_file 과 같은 길로 파일을 올리고,
// 형식을 정하면 화면이 다시 읽고, 찾기와 수준 버튼으로 거르고, 줄을 골라 AI 에게 보내는 것까지 본다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-log/check/core.check.mjs
// 트리의 check/core.check.mjs 와 같은 틀이다. 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다.
// 포트는 AIC_PORT, 기본 4571). AI 의 조작과 read_selection 은 코어의 Engine 과 Generations 를 직접 부른다. 사람의 일은 화면을 누르고 글자를 쳐서 한다.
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
import { WorkFiles } from '../../core/src/files/files.ts';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.AIC_PORT ?? 4571);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-log-core-'));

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
const made = await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: 'Log check', plugin: 'aic.log' });
const doc = made.documentId;
const ai = { documentId: doc, participant: AI_ID, tool: { name: 'check' } };
let reqNo = 0;
const latest = () => storage.transaction(doc, async (tx) => (await tx.latestRevision()));
async function aiApply(steps) {
  const r = await engine.apply(ai, { requestId: `ai-${(reqNo += 1)}`, base: await latest(), steps });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}
/** AI 의 add_file 과 같은 코어의 길로 파일을 작업에 더한다. MCP 의 add_file 처럼 더한 뒤 화면에 파일 알림을 보낸다(호스트가 파일 목록을 다시 읽는다). */
async function aiAddFile(name, text) {
  const p = path.join(tmp, `ai-${(reqNo += 1)}-${name}`);
  fs.writeFileSync(p, text);
  const r = await new WorkFiles(engine, reads).add(ai, p, name);
  engine.onNotice(doc, 'file', r.file.id);
  return r.file;
}
// 사람이 화면에서 한 조작은 아직 공통 history 에 들지 않았을 수 있다. 다른 참여자의 변경까지 얹은 상태를 읽는다
const screen = async () => { const r = await reads.readConcept(ai, null, null, { forScreen: true }); return r.withOthers ?? r.body; };
const aiText = async () => (await reads.readConcept(ai)).text;
const readSelection = async () => (await generations.readAnySelection(ai, null)).text;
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
  // 검사의 코어는 사용 통계를 두지 않아(startCoreServer 에 usage 가 없다) AIC 화면이 읽는 /api/usage-stats 가 404 다. 플러그인과 상관없다(표의 check 와 같다)
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon|\/api\/usage-stats$/.test(m.params.entry.url ?? '')) problems.push(`${m.params.entry.text}${m.params.entry.url ? ` (${m.params.entry.url})` : ''}`);
};
await send('Runtime.enable');
await send('Page.enable');
await send('Log.enable');
await send('Page.setInterceptFileChooserDialog', { enabled: true });
await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });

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
const frame = (expr) => inFrame((f) => /\/plugin\/aic\.log\/ui\//.test(f.url), expr);
const framePos = () => main(`(() => { const b = document.getElementById('view').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
// modifiers: Ctrl 2, Shift 8
async function clickAt(q, modifiers = 0) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, buttons: 0, modifiers });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: q.x, y: q.y, button: 'left', buttons: 1, clickCount: 1, modifiers });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: q.x, y: q.y, button: 'left', buttons: 0, clickCount: 1, modifiers });
  await sleep(150);
}
async function pluginPoint(selectorExpr, what) {
  const b = await waitFor(() => frame(`(() => { const b = ${selectorExpr}; if (!b || b.disabled || b.hidden) return null; b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); return r.width > 0 ? { x: r.left + Math.min(r.width / 2, 200), y: r.top + r.height / 2 } : null; })()`), what);
  const f = await framePos();
  return { x: f.x + b.x, y: f.y + b.y };
}
const findButton = (label) => `[...document.querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(label)} || x.getAttribute('aria-label') === ${JSON.stringify(label)})`;
const clickButton = async (label) => clickAt(await pluginPoint(findButton(label), `${label} 버튼`));
const clickRow = async (ref, modifiers = 0) => clickAt(await pluginPoint(`document.querySelector('.row[data-ref="${ref}"]')`, `${ref} 줄`), modifiers);
const KEYS = { Enter: 13, Escape: 27 };
async function key(k) {
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: KEYS[k], nativeVirtualKeyCode: KEYS[k] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: KEYS[k], nativeVirtualKeyCode: KEYS[k] });
  await sleep(150);
}
async function typeIn(id, text) {
  await clickAt(await pluginPoint(`document.getElementById(${JSON.stringify(id)})`, `${id} 칸`));
  await frame(`(() => { const i = document.getElementById(${JSON.stringify(id)}); i.select(); return true; })()`);
  if (text === '') await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }).then(() => send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }));
  else await send('Input.insertText', { text });
  await sleep(150);
}
async function chooseFile(file, before) {
  const c = await waitFor(() => choosers.length > before && choosers.at(-1), '파일 고르기 창');
  await send('DOM.setFileInputFiles', { files: [file], backendNodeId: c.backendNodeId }, c.sessionId);
}
const drawnRev = () => main('drawnRev');
const waitDrawn = async (rev) => waitFor(async () => (await drawnRev()) === rev && (await main(`renderedRevs.has(${JSON.stringify(rev)})`)), `화면이 ${rev} 를 그림`, 15000);
const refs = () => frame(`[...document.querySelectorAll('.row[data-ref]')].map((e) => e.getAttribute('data-ref'))`);
const rowOf = (ref) => frame(`(() => { const r = document.querySelector('.row[data-ref="${ref}"]'); return r ? { cls: r.className, cells: [...r.children].map((c) => c.textContent) } : null; })()`);
const textOf = (id) => frame(`(() => { const e = document.getElementById(${JSON.stringify(id)}); return e.hidden ? null : e.textContent; })()`);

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

const SERVER_LOG = [
  '2026-12-08 23:58:01,102 [INFO] Starting order-service 2.4.1',
  '2026-12-08 23:58:02,015 [INFO] Connected to the database (pool size 50)',
  '2026-12-09 00:12:40,003 [WARN] Slow query: open orders report (1,812 ms)',
  '2026-12-09 01:02:19,005 [WARN] Connection pool is 100% used (50 of 50)',
  '2026-12-09 01:02:29,006 [ERROR] Could not get a database connection within 10 s',
  'com.example.db.PoolTimeoutException: order-pool: no connection was free for 10000 ms',
  '    at com.example.db.Pool.borrow(Pool.java:212)',
  '    at com.example.orders.OrderRepository.findOpen(OrderRepository.java:88)',
  '2026-12-09 01:02:29,010 [ERROR] GET /api/orders 500 (10,004 ms)',
  '2026-12-09 01:02:31,450 [INFO] Shutting down',
];

try {
  await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });
  await waitDrawn(await latest());

  await step('빈 로그: 비었다는 글, "Format: not set", 파일 열기와 메뉴 아이콘이 보인다', async () => {
    assert.equal(await textOf('empty'), 'The log is empty. Open a log file, drop one here, or ask the AI to load one.');
    assert.equal(await textOf('fmt'), 'Format: not set');
    assert.equal(await frame(`document.getElementById('openFile').hidden || document.getElementById('menuBtn').hidden`), false);
  });

  let opened = null;
  await step('파일 열기: 사람이 [Open a log file] 로 고른 파일이 작업의 파일이 되고, 화면이 읽은 줄 수와 끝 줄을 log.load 하나로 보내며, 형식 없이 줄 그대로 보인다', async () => {
    const file = path.join(tmp, 'order-service.log');
    fs.writeFileSync(file, `${SERVER_LOG.join('\r\n')}\r\n`);
    const before = choosers.length;
    await clickButton('Open a log file');
    await chooseFile(file, before);
    await waitFor(async () => (await screen()).file?.fileName === 'order-service.log', '코어의 log.load');
    const s = await screen();
    opened = s.file.id;
    assert.equal(s.lines, 10);
    await waitDrawn(await latest());
    await waitFor(async () => (await refs()).length === 10, '열 줄');
    // 사람이 연 파일(log.load)은 AI 가 다음 요청을 보낼 때 AI 의 상태에 든다. 빈 요청으로 합친 뒤 읽는다(코어의 안내와 같다)
    await aiApply([]);
    assert.deepEqual(await refs(), SERVER_LOG.map((_, i) => `f${i + 1}`));
    assert.equal(await frame(`document.getElementById('viewport').className`), 'raw');
    const r5 = await rowOf('f5');
    assert.equal(r5.cells[3], SERVER_LOG[4]);
    assert.equal(r5.cls, 'row');
    assert.equal(await textOf('count'), '10 lines');
    // AI 는 파일의 앞줄과 화면이 보낸 끝 줄을 읽는다
    assert.match(await aiText(), /The first 10 lines of the file:\nf1 \| 2026-12-08 23:58:01,102 \[INFO\] Starting order-service 2\.4\.1\n/);
  });

  await step('형식: AI 가 format.set 을 보내면 화면이 모든 줄을 다시 읽어 시각과 수준을 칸에 넣고, 오류와 경고 줄을 칠하며, 스택 트레이스를 윗줄에 잇는다', async () => {
    await aiApply([{ op: 'format.set', input: { preset: 'space-date', join: true } }]);
    await waitDrawn(await latest());
    await waitFor(async () => (await textOf('fmt')) === 'Format: space-date', '형식 이름');
    assert.equal(await frame(`document.getElementById('viewport').className`), '');
    const r5 = await rowOf('f5');
    assert.deepEqual(r5.cells, ['5', '2026-12-09 01:02:29,006', 'error', 'Could not get a database connection within 10 s']);
    assert.equal(r5.cls, 'row lv-error');
    assert.equal((await rowOf('f4')).cls, 'row lv-warn');
    assert.equal((await rowOf('f7')).cls, 'row lv-error cont');
    const colors = await frame(`(() => { const bg = (ref) => getComputedStyle(document.querySelector('.row[data-ref="' + ref + '"]')).backgroundColor; return [bg('f1'), bg('f4'), bg('f5')]; })()`);
    assert.equal(new Set(colors).size, 3, `줄의 바탕: ${colors.join(', ')}`);
  });

  await step('거르기: [error] 는 오류 항목과 그 이어진 줄만, 찾기는 대소문자 없이 그 글이 든 항목만 보이고, 저장하는 조작은 없다', async () => {
    const rev = await latest();
    await clickButton('error');
    await waitFor(async () => (await refs()).join() === 'f5,f6,f7,f8,f9', '오류만');
    assert.equal(await textOf('count'), '5 of 10 lines');
    await typeIn('search', 'POOL');
    await waitFor(async () => (await refs()).join() === 'f5,f6,f7,f8', '오류 가운데 pool');
    await clickButton('error');
    await waitFor(async () => (await refs()).join() === 'f2,f4,f5,f6,f7,f8', 'pool 이 든 항목');
    await typeIn('search', '');
    await waitFor(async () => (await refs()).length === 10, '다시 모두');
    assert.equal(await latest(), rev);
  });

  await step('고르기: 누르면 한 줄, Shift 는 범위, Ctrl 은 더하기이고, 말을 적어 Enter 를 누르면 AI 가 read_selection 으로 그 줄과 말을 읽는다', async () => {
    await clickRow('f5');
    await waitFor(async () => (await textOf('quickCount')) === 'Line 5', '한 줄');
    await clickRow('f8', 8);
    await waitFor(async () => (await textOf('quickCount')) === '4 lines selected', 'Shift 범위');
    await clickRow('f9', 2);
    await waitFor(async () => (await textOf('quickCount')) === '5 lines selected', 'Ctrl 더하기');
    assert.ok((await rowOf('f6')).cls.includes('picked'));
    await typeIn('quickSaid', 'Why did the pool run out?');
    await key('Enter');
    const text = await waitFor(async () => { const t = await readSelection(); return /Why did the pool run out\?/.test(t) ? t : null; }, 'AI 가 읽는 선택');
    assert.match(text, /Selected lines \(5\), read with the current format/);
    assert.match(text, /- f5 \| 2026-12-09 01:02:29,006 \| error \| Could not get a database connection within 10 s/);
    assert.match(text, /- f9 \| 2026-12-09 01:02:29,010 \| error \| GET \/api\/orders 500/);
    await key('Escape');
  });

  await step('AI 가 더한 줄: 파일의 줄 뒤에 이어지고 번호가 a1 부터이며 맨 아래로 따라간다', async () => {
    await aiApply([{ op: 'line.append', input: { lines: ['2026-12-09 09:00:00,000 [INFO] Restarted by the AI', '2026-12-09 09:00:01,000 [ERROR] Still failing'] } }]);
    await waitDrawn(await latest());
    await waitFor(async () => (await refs()).slice(-2).join() === 'a1,a2', '더한 줄');
    assert.equal((await rowOf('a2')).cls, 'row lv-error added');
    assert.equal(await textOf('count'), '12 lines');
  });

  await step('끌어다 놓기: 놓은 파일이 앞의 파일을 바꾸고 AI 가 더한 줄은 지워지며 형식은 남는다', async () => {
    const file = path.join(tmp, 'second.log');
    fs.writeFileSync(file, '2026-12-10 08:00:00 INFO second file\n2026-12-10 08:00:01 WARN second warning\n');
    const at = await pluginPoint(`document.getElementById('viewport')`, '줄 칸');
    for (const type of ['dragEnter', 'dragOver', 'drop']) await send('Input.dispatchDragEvent', { type, x: at.x, y: at.y, data: { items: [], files: [file], dragOperationsMask: 1 } });
    await waitFor(async () => (await screen()).file?.fileName === 'second.log', '놓은 파일의 log.load');
    await waitDrawn(await latest());
    await waitFor(async () => (await refs()).join() === 'f1,f2', '새 파일의 줄');
    assert.deepEqual((await rowOf('f2')).cells, ['2', '2026-12-10 08:00:01', 'warn', 'second warning']);
    assert.equal((await screen()).chunks.length, 0);
    assert.notEqual((await screen()).file.id, opened);
  });

  await step('모두 지우기: 메뉴의 [Clear all] 은 한 번 더 묻고, [Cancel] 은 아무것도 하지 않으며 [Clear] 가 log.clear 를 보낸다', async () => {
    const rev = await latest();
    await clickButton('More');
    await clickButton('Clear all');
    assert.match(await textOf('menu'), /Clear all lines from this screen\? The file stays in the work files\./);
    await clickButton('Cancel');
    assert.equal(await textOf('menu'), null);
    assert.equal(await latest(), rev);
    await clickButton('More');
    await clickButton('Clear all');
    await clickButton('Clear');
    await waitFor(async () => (await screen()).file === null, '코어의 log.clear');
    await waitDrawn(await latest());
    await waitFor(async () => (await textOf('empty'))?.startsWith('The log is empty.'), '빈 로그');
    assert.equal(await textOf('fmt'), 'Format: space-date');
  });

  await step('AI 가 올린 큰 파일: add_file 과 log.load 뒤 화면이 파일을 직접 읽어 마지막 20,000 줄만 보이고 그렇다고 알리며, 보이는 줄만 그린다', async () => {
    const lines = Array.from({ length: 25000 }, (_, i) => `2026-12-10 09:00:00 ${i % 1000 === 999 ? 'ERROR' : 'INFO'} request ${i + 1}`);
    const f = await aiAddFile('big.log', `${lines.join('\n')}\n`);
    await aiApply([{ op: 'log.load', input: { file: f.id, lines: 25000 } }]);
    await waitDrawn(await latest());
    await waitFor(async () => (await textOf('notice')) === 'Showing the last 20,000 of 25,000 lines.', '자른 줄 알림', 20000).catch(async (e) => { throw new Error(`${e.message}: notice ${JSON.stringify(await textOf('notice'))}, count ${JSON.stringify(await textOf('count'))}, error ${JSON.stringify(await textOf('error'))}, toast ${JSON.stringify(await textOf('toast'))}`); });
    assert.equal(await textOf('count'), '20,000 lines');
    const drawn = await refs();
    assert.ok(drawn.length > 10 && drawn.length < 100, `그린 줄 ${drawn.length}`);
    assert.equal(drawn.at(-1), 'f25000');
    await clickButton('error');
    await waitFor(async () => (await textOf('count')) === '20 of 20,000 lines', '오류 스무 줄');
    await clickButton('error');
  });

  assert.equal(problems.length, 0, `브라우저 오류: ${problems.join(' / ')}`);
} catch (e) {
  results.push(`실패: ${e.message}`);
  process.exitCode = 1;
} finally {
  console.log(results.join('\n'));
  if (problems.length) console.log(`브라우저 오류 ${problems.length}개:\n${problems.join('\n')}`);
  // 브라우저에게 스스로 끝내라고 먼저 말한다. Windows 에서는 kill 만으로 Edge 가 남을 수 있다(트리의 check 와 같다)
  await Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]);
  ws.close();
  browser.kill();
  await server.close();
  await storage.close();
  await sleep(300);
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
process.exit(process.exitCode ?? 0);
