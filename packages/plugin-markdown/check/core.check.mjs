// 실제 코어와 실제 호스트 화면으로 Markdown 화면을 눌러 본다. AI 가 쓴 문서를 그리고(Mermaid, KaTeX, 코드 색, 표, 할 일 목록), 사람이 블록과 절과
// 코드 줄과 글자와 Mermaid 그림 안의 상자, 화살표, 참가자, 메시지와 원문 줄을 골라 AI 에게 보내고, .md 파일을 열고, .md 와 HTML 로 저장하는 것까지 본다.
// npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-markdown/check/core.check.mjs
// 로그의 check/core.check.mjs 와 같은 틀이다. 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다.
// 포트는 AIC_PORT, 기본 4591). 임시 폴더는 AIC_CHECK_TMP 아래(기본은 운영체제의 임시 폴더)에 만들고 끝나면 지운다. AI 의 조작과 read_selection 은
// 코어의 Engine 과 Generations 를 직접 부르고, show_on_screen 은 MCP 로 부른다. 사람의 일은 화면을 누르고 끌고 글자를 쳐서 한다.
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
import { WorkFiles } from '../../core/src/files/files.ts';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.AIC_PORT ?? 4591);
const DEBUG = PORT + 1;
const shots = process.env.AIC_SHOTS ?? null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(process.env.AIC_CHECK_TMP ?? os.tmpdir(), 'aic-md-core-'));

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
const aiKey = await auth.issue(AI_ID);
const engine = new Engine(storage, runner, plugins);
const reads = new Reads(engine);
const generations = new Generations(engine, reads);
const files = new WorkFiles(engine, reads);
const made = await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: 'Markdown check', plugin: 'aic.markdown' });
const doc = made.documentId;
const ai = { documentId: doc, participant: AI_ID, tool: { name: 'check' } };
let reqNo = 0;
const latest = () => storage.transaction(doc, async (tx) => (await tx.latestRevision()));
async function aiApply(steps) {
  const r = await engine.apply(ai, { requestId: `ai-${(reqNo += 1)}`, base: await latest(), steps });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}
async function aiAddFile(name, bytes) {
  const p = path.join(tmp, `ai-${(reqNo += 1)}-${name}`);
  fs.writeFileSync(p, bytes);
  const r = await files.add(ai, p, name);
  engine.onNotice(doc, 'file', r.file.id);
  return r.file;
}
/** 작업 파일의 원본 바이트. */
async function fileBytes(id) {
  const c = await files.content(ai, id, false);
  if (!c) return null;
  if (Buffer.isBuffer(c.body)) return c.body;
  const parts = [];
  for await (const x of Readable.from(c.body)) parts.push(Buffer.from(x));
  return Buffer.concat(parts);
}
const screen = async () => { const r = await reads.readConcept(ai, null, null, { forScreen: true }); return r.withOthers ?? r.body; };
const readSelection = async () => (await generations.readAnySelection(ai, null)).text;
const server = await startCoreServer({ engine, auth, plugins, port: PORT, language: 'en' });

let mcpSession = null;
let mcpNo = 0;
async function mcp(tool, args) {
  const headers = { authorization: `Bearer ${aiKey}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  if (!mcpSession) {
    const init = await fetch(`${server.url}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: (mcpNo += 1), method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'markdown-check', version: '1' } } }) });
    mcpSession = init.headers.get('mcp-session-id');
    await init.text();
    await (await fetch(`${server.url}/mcp`, { method: 'POST', headers: { ...headers, 'mcp-session-id': mcpSession }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) })).text();
  }
  const j = await (await fetch(`${server.url}/mcp`, { method: 'POST', headers: { ...headers, 'mcp-session-id': mcpSession }, body: JSON.stringify({ jsonrpc: '2.0', id: (mcpNo += 1), method: 'tools/call', params: { name: tool, arguments: args } }) })).json();
  if (j.error) throw new Error(JSON.stringify(j.error));
  const text = j.result.content[0].text;
  return text.startsWith('{') ? JSON.parse(text) : { text };
}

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
  // 검사의 코어는 사용 통계를 두지 않아 AIC 화면이 읽는 /api/usage-stats 가 404 다. 플러그인과 상관없다(로그의 check 와 같다)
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
const frame = (expr) => inFrame((f) => /\/plugin\/aic\.markdown\/ui\//.test(f.url), expr);
const framePos = () => main(`(() => { const b = document.getElementById('view').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
const M = { ctrl: 2, shift: 8 };
async function mouse(type, q, modifiers = 0, buttons = 0) {
  await send('Input.dispatchMouseEvent', { type, x: q.x, y: q.y, button: type === 'mouseMoved' ? 'none' : 'left', buttons, clickCount: 1, modifiers });
}
async function clickAt(q, modifiers = 0) {
  await mouse('mouseMoved', q, modifiers);
  await mouse('mousePressed', q, modifiers, 1);
  await mouse('mouseReleased', q, modifiers, 0);
  await sleep(200);
}
async function dragFrom(a, b, modifiers = 0) {
  await mouse('mouseMoved', a, modifiers);
  await mouse('mousePressed', a, modifiers, 1);
  for (let i = 1; i <= 5; i += 1) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x + ((b.x - a.x) * i) / 5, y: a.y + ((b.y - a.y) * i) / 5, button: 'left', buttons: 1, modifiers });
  await mouse('mouseReleased', b, modifiers, 0);
  await sleep(250);
}
/** 화면 안의 요소 하나의 가운데(호스트 문서의 좌표). expr 은 요소를 돌려주는 식이다. 끌기의 둘째 점처럼 앞의 점이 움직이면 안 될 때는 scroll 을 끈다. */
async function pluginPoint(expr, what, scroll = true) {
  const b = await waitFor(() => frame(`(() => { const b = ${expr}; if (!b || b.disabled || b.hidden) return null; ${scroll ? "b.scrollIntoView({ block: 'center' });" : ''} const r = b.getBoundingClientRect(); return r.width > 0 || r.height > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`), what);
  const f = await framePos();
  return { x: f.x + b.x, y: f.y + b.y };
}
/** 글 안의 낱말의 처음이나 끝(호스트 문서의 좌표). 스크롤은 하지 않는다. */
async function wordPoint(blockExpr, word, end) {
  const b = await frame(`(() => {
    const host = ${blockExpr};
    const w = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const i = n.data.indexOf(${JSON.stringify(word)});
      if (i < 0) continue;
      const r = document.createRange();
      const at = ${end ? `i + ${word.length}` : 'i'};
      r.setStart(n, ${end ? 'at - 1' : 'at'});
      r.setEnd(n, ${end ? 'at' : 'at + 1'});
      const q = r.getBoundingClientRect();
      return { x: ${end ? 'q.right - 1' : 'q.left + 1'}, y: q.top + q.height / 2 };
    }
    return null;
  })()`);
  assert.ok(b, `낱말 ${word}`);
  const f = await framePos();
  return { x: f.x + b.x, y: f.y + b.y };
}
const block = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
const clickEl = async (expr, what, modifiers = 0) => clickAt(await pluginPoint(expr, what), modifiers);
const KEYS = { Enter: 13, Escape: 27 };
async function key(k) {
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: KEYS[k], nativeVirtualKeyCode: KEYS[k] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: KEYS[k], nativeVirtualKeyCode: KEYS[k] });
  await sleep(200);
}
async function chooseFile(file, before) {
  const c = await waitFor(() => choosers.length > before && choosers.at(-1), '파일 고르기 창');
  await send('DOM.setFileInputFiles', { files: [file], backendNodeId: c.backendNodeId }, c.sessionId);
}
const drawnRev = () => main('drawnRev');
const waitDrawn = async (rev) => waitFor(async () => (await drawnRev()) === rev && (await main(`renderedRevs.has(${JSON.stringify(rev)})`)), `화면이 ${rev} 를 그림`, 15000);
const talk = () => frame(`(() => { const t = document.getElementById('talk'); return t.hidden ? null : document.getElementById('talkCount').textContent; })()`);
const countOf = (sel) => frame(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
async function shot(name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `markdown-${name}.png`), Buffer.from(r.data, 'base64'));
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

const DOC = [
  '# Payment service design',
  '',
  'This note explains how **payments** move through the service. The fee is $f = 0.03 \\cdot a$ of the amount.',
  '',
  '## 1. Flow',
  '',
  '```mermaid',
  'flowchart LR',
  '  A["Client"] --> B{"Check the input"}',
  '  B -->|valid| C["Charge the card"]',
  '  B -->|invalid| D["Show an error"]',
  '```',
  '',
  '## 2. Messages',
  '',
  '```mermaid',
  'sequenceDiagram',
  '  participant U as User',
  '  participant S as Server',
  '  U->>S: Pay 10 dollars',
  '  S-->>U: Receipt',
  '```',
  '',
  '## 3. Limits',
  '',
  '| Limit | Value |',
  '|---|---|',
  '| Amount | 10,000 |',
  '| Calls per minute | 60 |',
  '',
  '- [x] Write the design',
  '- [ ] Review the design',
  '',
  '```js',
  'const fee = amount * 0.03;',
  'return fee;',
  '```',
  '',
  '$$',
  '\\sum_{i=1}^{n} a_i',
  '$$',
  '',
  '## 4. Broken',
  '',
  '```mermaid',
  'flowchart LR',
  '  A -->',
  '```',
  '',
  'Bad math $\\frac{1}{$ here.',
];
const LINE = (text) => DOC.indexOf(text) + 1;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

try {
  await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });
  await waitDrawn(await latest());

  await step('빈 문서: 비었다는 글과 여는 버튼이 보인다', async () => {
    const empty = await waitFor(() => frame(`(() => { const e = document.getElementById('empty'); return e.hidden ? null : e.textContent; })()`), '빈 문서 글');
    assert.match(empty, /^The document is empty\. Ask the AI to write it/);
    assert.equal(await frame(`document.getElementById('openBtn').hidden`), false);
  });

  await step('그리기: AI 의 doc.set 뒤 화면이 Mermaid 그림 둘(flowchart, sequence), KaTeX 수식, 코드 색과 줄 번호, 표, 할 일 상자를 CSP 안에서 그리고, 그리지 못한 그림과 수식은 그 자리에 오류로 보인다', async () => {
    await aiApply([{ op: 'doc.set', input: { text: DOC.join('\n'), title: 'Payment design' } }]);
    await waitDrawn(await latest());
    await waitFor(async () => (await countOf('.mmd svg')) === 2 && (await countOf('.mmd-err')) === 1, 'Mermaid 그림 둘과 오류 하나', 20000);
    assert.equal(await frame(`document.querySelector('.mmd[data-b] svg').getAttribute('aria-roledescription')`), 'flowchart-v2');
    assert.equal(await countOf('.mmd svg g.node'), 4);
    assert.equal(await countOf('.mmd svg [data-et="message"]'), 2);
    assert.match(await frame(`document.querySelector('.mmd-err').textContent`), /This diagram cannot be drawn: /);
    assert.ok((await countOf('.katex')) >= 2, 'KaTeX 수식');
    assert.equal(await countOf('.math.err'), 1);
    assert.equal(await countOf('.code .cl'), 2);
    assert.ok((await countOf('.code .kw')) >= 1, '코드 색');
    assert.equal(await countOf('table td'), 4);
    assert.equal(await countOf('li.task .box.done'), 1);
    assert.equal(await frame(`document.getElementById('docTitle').textContent`), 'Payment design');
    assert.match(await frame(`document.getElementById('status').textContent`), /^50 lines, 2 parts not drawn$/);
    await shot('drawn');
  });

  await step('블록 고르기와 넓히기: 표의 칸을 누르면 칸, 다시 누르면 줄, 또 누르면 표가 골라지고, 고르기만 한 것도 read_selection 에 나온다', async () => {
    const cell = `[...document.querySelectorAll('td')].find((x) => x.textContent === '60')`;
    await clickEl(cell, '60 칸');
    assert.match(await talk(), /^Table cell "Value" L29$/);
    let sel = await readSelection();
    assert.match(sel, /only picked on the screen/);
    assert.match(sel, /1\. Table cell, line 29, under "Payment service design > 3\. Limits":\n {3}Table: row 2, column 2 "Value", cell "60"\n {3}29 \| \| Calls per minute \| 60 \|/);
    await clickEl(cell, '60 칸');
    assert.match(await talk(), /^Table row L29$/);
    await clickEl(cell, '60 칸');
    assert.match(await talk(), /^Table L26-29$/);
    sel = await readSelection();
    assert.match(sel, /1\. Table, lines 26 to 29[^\n]*\n {3}Table: 2 columns and 2 rows under the header/);
    await clickEl(cell, '60 칸');
    assert.equal(await talk(), null, '표 다음은 고른 것이 없다');
  });

  await step('Ctrl 과 Shift: Ctrl 로 더하고 빼며, Shift 는 앞서 누른 블록부터 이어진 블록들을 고른다', async () => {
    await clickEl(`[...document.querySelectorAll('li.task')][0]`, '첫 할 일');
    assert.match(await talk(), /^List item L31$/);
    await clickEl(`[...document.querySelectorAll('li.task')][1]`, '둘째 할 일', M.shift);
    assert.equal(await talk(), '2 selected');
    await clickEl(block('h1'), '제목', M.ctrl);
    assert.equal(await talk(), '3 selected');
    await clickEl(block('h1'), '제목', M.ctrl);
    assert.equal(await talk(), '2 selected');
    const sel = await readSelection();
    assert.match(sel, /1\. List item, line 31[^\n]*\n {3}Bulleted list, task done \[x\]/);
    assert.match(sel, /2\. List item, line 32[^\n]*\n {3}Bulleted list, task not done \[ \]/);
    assert.match(sel, /More than one place is selected/);
  });

  await step('절: 제목 옆의 § 를 누르면 그 제목과 절 전체가 골라진다', async () => {
    await clickEl(`[...document.querySelectorAll('.sec')].find((x) => x.parentElement.textContent.includes('3. Limits'))`, '3. Limits 의 §');
    assert.match(await talk(), /^Section "3\. Limits" L24-41$/);
    assert.ok((await countOf('.picked-sec')) >= 4, '절의 블록들이 칠해진다');
    assert.match(await readSelection(), /1\. Section, lines 24 to 41, under "Payment service design":\n {3}Heading level 2: "3\. Limits"/);
  });

  await step('코드 줄: 코드 블록의 줄 번호를 끌면 그 줄들이 골라진다', async () => {
    const a = await pluginPoint(`document.querySelector('.code .cl[data-cl="1"] .ln')`, '코드 1줄 번호');
    const b = await pluginPoint(`document.querySelector('.code .cl[data-cl="2"] .ln')`, '코드 2줄 번호', false);
    await dragFrom(a, b);
    assert.match(await talk(), /^Code lines 1-2 L35-36$/);
    assert.match(await readSelection(), /1\. Code lines, lines 35 to 36[^\n]*\n {3}Language: js; code lines 1 to 2 of the block\n {3}35 \| const fee = amount \* 0\.03;/);
    await clickEl(`document.querySelector('.code .cl[data-cl="2"] .ln')`, '코드 2줄 번호');
    assert.match(await talk(), /^Code line 2 L36$/);
  });

  await step('Mermaid flowchart: 상자를 누르면 그 상자의 id, 글, 원문 줄이, 화살표의 글을 누르면 처음과 끝 상자가 가고, 같은 것을 다시 누르면 그림 전체다', async () => {
    const node = `[...document.querySelectorAll('.mmd svg g.node')].find((g) => g.textContent.includes('Check the input'))`;
    await clickEl(node, 'Check the input 상자');
    assert.match(await talk(), /^Box "Check the input" L9$/);
    assert.equal(await countOf('.picked-item'), 1);
    let sel = await readSelection();
    assert.match(sel, /1\. Item in a Mermaid diagram, lines 7 to 12[^\n]*\n {3}In the flowchart diagram: node id "B" labeled "Check the input", written at line 9/);
    await clickEl(`[...document.querySelectorAll('.mmd svg g.edgeLabel')].find((g) => g.textContent.includes('invalid'))`, 'invalid 화살표 글');
    assert.match(await talk(), /^Arrow B → D L11$/);
    sel = await readSelection();
    assert.match(sel, /In the flowchart diagram: arrow from B to D id "L_B_D_0" labeled "invalid", written at line 11/);
    await clickEl(`document.querySelector('.mmd svg [data-hit="L_A_B_0"]')`, 'A 에서 B 로 가는 선');
    assert.match(await talk(), /^Arrow A → B L9$/);
    await clickEl(`document.querySelector('.mmd svg [data-hit="L_A_B_0"]')`, 'A 에서 B 로 가는 선');
    assert.match(await talk(), /^Diagram L7-12$/);
    assert.match(await readSelection(), /1\. Mermaid diagram, lines 7 to 12[^\n]*\n {3}Mermaid diagram: flowchart/);
  });

  await step('Mermaid sequence: 참가자와 메시지를 누르면 그 id 와 글과 원문 줄이 가고, Ctrl 로 둘을 함께 고른다', async () => {
    await clickEl(`document.querySelectorAll('.mmd svg')[1].querySelector('[data-et="participant"][data-id="S"]')`, 'Server 참가자');
    assert.match(await talk(), /^Participant "Server" L19$/);
    await clickEl(`[...document.querySelectorAll('.mmd svg text.messageText')].find((t) => t.textContent === 'Receipt')`, 'Receipt 메시지', M.ctrl);
    assert.equal(await talk(), '2 selected');
    const sel = await readSelection();
    assert.match(sel, /In the sequence diagram: participant id "S" labeled "Server", written at line 19/);
    assert.match(sel, /In the sequence diagram: message id "[^"]+" labeled "Receipt", written at line 21/);
  });

  await step('그리지 못한 것: 오류가 난 Mermaid 그림과 수식을 고르면 그 오류가 함께 간다', async () => {
    await clickEl(block('.mmd-err'), '그리지 못한 그림');
    assert.match(await talk(), /^Diagram L45-48$/);
    assert.match(await readSelection(), /Mermaid diagram: flowchart\n {3}The screen could not draw this diagram: "/);
    await clickEl(block('.math.err'), '그리지 못한 수식');
    assert.match(await talk(), /^Math in text L50$/);
    assert.match(await readSelection(), /Math \(in the text\): "\\\\frac\{1\}\{"\. The screen could not draw it: "/);
  });

  await step('글자 끌기: 문단 안의 낱말을 끌면 그 글자와 앞뒤 글자가 간다', async () => {
    const p = block('#doc > p');
    await frame(`${p}.scrollIntoView({ block: 'center' })`);
    const a = await wordPoint(p, 'explains', false);
    const b = await wordPoint(p, 'payments', true);
    await dragFrom(a, b);
    assert.match(await talk(), /^Text "explains how payments" L3$/);
    assert.match(await readSelection(), /1\. Text, line 3[^\n]*\n {3}Dragged text: "explains how payments", after "This note ", before " move through the service\./);
  });

  await step('보내기: 말을 쓰고 Enter 를 누르면 선택이 AI 에게 가고 칸이 빈다', async () => {
    await clickEl(block('#talkSaid'), '말 칸');
    await send('Input.insertText', { text: 'Say who makes the payment' });
    await key('Enter');
    const sel = await waitFor(async () => { const s = await generations.readAnySelection(ai, null); return s.selection ? s.text : null; }, '보낸 선택');
    assert.match(sel, /Say who makes the payment/);
    assert.match(sel, /Dragged text: "explains how payments"/);
    assert.equal(await frame(`document.getElementById('talkSaid').value`), '');
  });

  await step('원문 보기와 목차: 원문 칸의 줄 번호를 끌면 원문 줄이, 목차의 제목을 누르면 그 절이 골라지고 문서가 그곳으로 간다', async () => {
    await clickEl(block('#sourceBtn'), '원문 버튼');
    await waitFor(async () => (await countOf('#source .sl')) === DOC.length, '원문 줄');
    const a = await pluginPoint(`document.querySelector('#source .sl[data-l="26"] .sn')`, '원문 26줄');
    const b = await pluginPoint(`document.querySelector('#source .sl[data-l="28"] .sn')`, '원문 28줄', false);
    await dragFrom(a, b);
    assert.match(await talk(), /^Source L26-28$/);
    assert.equal(await countOf('#source .sl.picked'), 3);
    assert.match(await readSelection(), /1\. Source lines, lines 26 to 28, under "Payment service design > 3\. Limits":/);
    await clickEl(block('#outlineBtn'), '목차 버튼');
    await clickEl(`[...document.querySelectorAll('#outline button.o')].find((x) => x.textContent.includes('4. Broken'))`, '목차의 4. Broken');
    assert.match(await talk(), /^Section "4\. Broken" L43-50$/);
    await shot('panels');
    await clickEl(block('#sourceBtn'), '원문 버튼');
    await clickEl(block('#outlineBtn'), '목차 버튼');
  });

  await step('AI 의 변경: 고른 절은 줄이 옮겨 가도 따라가고, show_on_screen 은 마지막으로 바뀐 블록을 AI 색으로 보인다', async () => {
    await clickEl(`[...document.querySelectorAll('.sec')].find((x) => x.parentElement.textContent.includes('3. Limits'))`, '3. Limits 의 §');
    await aiApply([{ op: 'lines.set', input: { from: 3, to: 2, text: 'A second paragraph.\n\n' } }]);
    await waitDrawn(await latest());
    await waitFor(async () => /^Section "3\. Limits" L26-43$/.test(await talk()), '옮겨 간 절');
    assert.ok((await countOf('.changed')) >= 1, '바뀐 블록이 잠깐 칠해진다');
    const out = await mcp('show_on_screen', { document: doc, records: ['md1'], said: 'Here is the new paragraph' });
    assert.ok(out.shown >= 1, `사람의 화면이 받는다 (${JSON.stringify(out)})`);
    await waitFor(async () => (await countOf('.ai-show')) >= 1, 'AI 가 보인 블록');
    assert.equal(await frame(`document.querySelector('.ai-show').textContent`), 'A second paragraph.');
    await shot('show');
    await clickEl(block('h1'), '제목');
    await waitFor(async () => (await countOf('.ai-show')) === 0, '다른 곳을 누르면 AI 색이 사라진다');
  });

  await step('그림: AI 가 add_file 로 넣은 그림 파일을 ![...](file-N) 으로 쓰면 화면이 그 파일을 읽어 보이고, 바깥 주소의 그림은 불러오지 않고 주소를 보인다', async () => {
    const f = await aiAddFile('dot.png', PNG);
    const r = await aiApply([{ op: 'lines.set', input: { from: 5, to: 4, text: `![A dot](${f.id})\n\n![Logo](https://example.com/logo.png)\n\n` } }]);
    assert.doesNotMatch(r.summary ?? '', /is not a file of this work/);
    await waitDrawn(await latest());
    await waitFor(async () => (await frame(`document.querySelector('.pic[data-file] img')?.getAttribute('src')?.slice(0, 15) ?? ''`)) === 'data:image/png;', '그림');
    assert.match(await frame(`document.querySelector('.pic.out').textContent`), /Logo\s*https:\/\/example\.com\/logo\.png/);
    await clickEl(block('.pic[data-file] img'), '그림');
    assert.match(await readSelection(), /Picture "A dot" at "file-\d+"/);
  });

  await step('.md 저장: 저장 메뉴의 Markdown 파일은 문서 글 그대로의 파일을 작업에 넣고 결과물로 적는다', async () => {
    await key('Escape');
    await clickEl(block('#saveBtn'), '저장 버튼');
    await clickEl(`document.querySelector('#menu [data-save="md"]')`, 'Markdown 파일');
    const s = await waitFor(async () => { const b = await screen(); return b.outputs.find((o) => o.format === 'md') ? b : null; }, '결과물 md', 15000);
    const o = s.outputs.find((x) => x.format === 'md');
    assert.equal(o.name, 'Payment design.md');
    assert.equal((await fileBytes(o.file)).toString('utf8'), s.text);
  });

  await step('HTML 저장: 그린 문서, Mermaid 의 SVG, KaTeX 와 그림을 담고 스크립트와 바깥 주소가 없는 한 파일을 만든다', async () => {
    await clickEl(block('#saveBtn'), '저장 버튼');
    await clickEl(`document.querySelector('#menu [data-save="html"]')`, 'HTML 쪽');
    const s = await waitFor(async () => { const b = await screen(); return b.outputs.find((o) => o.format === 'html') ? b : null; }, '결과물 html', 20000);
    const o = s.outputs.find((x) => x.format === 'html');
    assert.equal(o.name, 'Payment design.html');
    const html = (await fileBytes(o.file)).toString('utf8');
    assert.match(html, /^<!doctype html>/);
    assert.match(html, /Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"/);
    assert.doesNotMatch(html, /<script/i);
    assert.equal((html.match(/<svg[^>]+aria-roledescription="(flowchart-v2|sequence)"/g) ?? []).length, 2);
    assert.match(html, /class="katex"/);
    assert.match(html, /@font-face/);
    assert.match(html, /<img src="data:image\/png;base64,/);
    assert.doesNotMatch(html, /data-b=|class="sec"|class="ln"|data-hit/);
    // 바깥 주소를 불러오는 곳이 없다. 바깥 그림의 주소는 글로만 있다
    assert.doesNotMatch(html, /(src|href)\s*=\s*"(?!data:|#)/);
    assert.doesNotMatch(html, /url\(\s*['"]?(?!data:|#)/);
    assert.match(html, /https:\/\/example\.com\/logo\.png<\/span>/);
    fs.writeFileSync(path.join(tmp, 'saved.html'), html);
  });

  await step('저장한 HTML 은 브라우저에서 바깥 것을 불러오지 않고 열린다', async () => {
    const before = problems.length;
    await send('Page.navigate', { url: `file:///${path.join(tmp, 'saved.html').replace(/\\/g, '/')}` });
    await sleep(800);
    assert.equal(await main(`document.querySelectorAll('svg[aria-roledescription]').length`), 2);
    assert.ok((await main(`document.querySelectorAll('.katex').length`)) >= 2);
    assert.equal(await main(`document.querySelector('img').naturalWidth`), 1);
    await shot('saved-html');
    assert.equal(problems.length, before, `저장한 HTML 의 오류: ${problems.slice(before).join(' / ')}`);
    await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });
    await waitDrawn(await latest());
    await waitFor(async () => (await countOf('.mmd svg')) === 2, '다시 연 화면의 그림', 20000);
  });

  await step('.md 열기: 사람이 고른 .md 파일을 읽고, 화면 안에서 바꿀지 물은 뒤 doc.set 하나로 문서를 바꾼다', async () => {
    const file = path.join(tmp, 'notes.md');
    fs.writeFileSync(file, '\uFEFF# Meeting notes\r\n\r\n- Decide the fee\r\n');
    const before = choosers.length;
    await clickEl(block('#openBtn'), '열기 버튼');
    await chooseFile(file, before);
    await waitFor(() => frame(`!document.getElementById('confirm').hidden`), '바꿀지 묻는 칸');
    assert.match(await frame(`document.getElementById('confirm').textContent`), /Replace the document with notes\.md\?/);
    await clickEl(`[...document.querySelectorAll('#confirm button')].find((x) => x.textContent === 'Replace')`, 'Replace 버튼');
    await waitFor(async () => (await screen()).text === '# Meeting notes\n\n- Decide the fee\n', '바뀐 문서');
    assert.equal((await screen()).title, 'notes');
    await waitDrawn(await latest());
    assert.equal(await frame(`document.querySelector('#doc h1').firstChild.textContent`), 'Meeting notes');
  });

  await step('어두운 색: 운영체제가 어두운 색이면 Mermaid 를 어두운 색으로 다시 그린다', async () => {
    await aiApply([{ op: 'doc.set', input: { text: DOC.join('\n') } }]);
    await waitDrawn(await latest());
    await waitFor(async () => (await countOf('.mmd svg')) === 2, '그림', 20000);
    const light = await frame(`getComputedStyle(document.querySelector('.mmd svg g.node rect, .mmd svg g.node polygon')).fill`);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await waitFor(async () => (await frame(`getComputedStyle(document.querySelector('.mmd svg g.node rect, .mmd svg g.node polygon')).fill`)) !== light, '어두운 그림', 20000);
    await shot('dark');
    await send('Emulation.setEmulatedMedia', { features: [] });
  });

  assert.equal(problems.length, 0, `브라우저 오류: ${problems.join(' / ')}`);
} catch (e) {
  results.push(`실패: ${e.message}`);
  process.exitCode = 1;
} finally {
  console.log(results.join('\n'));
  if (problems.length) console.log(`브라우저 오류 ${problems.length}개:\n${problems.join('\n')}`);
  // 브라우저에게 스스로 끝내라고 먼저 말한다. Windows 에서는 kill 만으로 Edge 가 남을 수 있다(로그의 check 와 같다)
  await Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]);
  ws.close();
  browser.kill();
  await server.close();
  await storage.close();
  await sleep(300);
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
process.exit(process.exitCode ?? 0);
