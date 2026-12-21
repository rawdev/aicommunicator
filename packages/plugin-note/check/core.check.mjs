// 실제 코어와 실제 호스트 화면으로 노트 화면을 눌러 본다. AI 가 쓴 노트(제목, 글, 수식, 표, 차트, 그림)를 그리고, AI 의 첨삭을 색과 여백의 카드로
// 보이고, 사람이 받아들이고 버리고, 글자와 수식의 부분과 표의 칸과 차트의 값을 골라 AI 에게 보내고, HTML 과 PNG 로 저장하는 것까지 본다.
// npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-note/check/core.check.mjs
// Markdown 의 check/core.check.mjs 와 같은 틀이다. 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다.
// 포트는 AIC_PORT, 기본 4597, 한국어 화면은 그 다음다음 포트). 임시 폴더는 AIC_CHECK_TMP 아래(기본은 운영체제의 임시 폴더)에 만들고 끝나면 지운다.
// AI 의 조작과 read_selection 은 코어의 Engine 과 Generations 를 직접 부르고, show_on_screen 은 MCP 로 부른다. 사람의 일은 화면을 누르고 끌고
// 글자를 쳐서 한다. Edge 나 Chrome 이 필요하다(AIC_BROWSER). AIC_SHOTS 에 폴더를 주면 화면을 찍어 둔다.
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
const PORT = Number(process.env.AIC_PORT ?? 4597);
const DEBUG = PORT + 1;
const shots = process.env.AIC_SHOTS ?? null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(process.env.AIC_CHECK_TMP ?? os.tmpdir(), 'aic-note-core-'));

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
const made = await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: 'Note check', plugin: 'aic.note' });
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
    const init = await fetch(`${server.url}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: (mcpNo += 1), method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'note-check', version: '1' } } }) });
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
const frame = (expr) => inFrame((f) => /\/plugin\/aic\.note\/ui\//.test(f.url), expr);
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
  fs.writeFileSync(path.join(shots, `note-${name}.png`), Buffer.from(r.data, 'base64'));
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

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const typeText = async (text) => { await send('Input.insertText', { text }); await sleep(150); };
const mk = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
const textOf = (sel) => frame(`${mk(sel)}?.textContent ?? null`);
const cardOf = (id) => `document.querySelector('#margin .card[data-mark="${id}"]')`;

try {
  await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });
  await waitDrawn(await latest());

  await step('빈 노트: 비었다는 글이 보인다', async () => {
    const empty = await waitFor(() => frame(`(() => { const e = document.getElementById('empty'); return e.hidden ? null : e.textContent; })()`), '빈 노트 글');
    assert.match(empty, /^The note is empty\. Ask the AI to write it/);
  });

  let pic;
  await step('그리기: AI 가 쓴 제목, 글(굵게, 코드, 인라인 수식), 수식, 표, 표를 그리는 차트, 그림, 나눔 줄을 CSP 안에서 그린다', async () => {
    pic = await aiAddFile('dot.png', PNG);
    await aiApply([
      { op: 'note.set', input: { title: 'Quadratic' } },
      { op: 'block.add', input: { kind: 'heading', text: 'Solve x^2 - 3x + 2 = 0' } },
      { op: 'block.add', input: { kind: 'text', text: 'We need two numbers with product **2** and sum $-3$. Use `factor`.' } },
      { op: 'block.add', input: { kind: 'math', tex: '\\begin{aligned} x^2 - 3x + 2 &= (x+1)(x-2) \\\\ &= 0 \\end{aligned}' } },
      { op: 'block.add', as: '$t', input: { kind: 'table', columns: [{ name: 'x', type: 'number' }, { name: 'f(x)', type: 'number' }], rows: [[0, 2], [1, 0], [2, 1], [3, 2]], caption: 'Values of f' } },
      { op: 'block.add', input: { kind: 'chart', table: '$t', chart: { kind: 'bar', x: 'x', y: ['f(x)'], title: 'f(x)' } } },
      { op: 'block.add', input: { kind: 'image', file: pic.id, alt: 'A dot', width: 120 } },
      { op: 'block.add', input: { kind: 'divider' } },
      { op: 'block.add', input: { kind: 'text', text: 'Bad math $\\frac{1}{$ here.' } },
    ]);
    await waitDrawn(await latest());
    assert.equal(await textOf('#noteTitle'), 'Quadratic');
    assert.equal(await textOf('.nt-title'), 'Quadratic');
    assert.equal(await countOf('h1.nb'), 1);
    assert.ok((await countOf('.katex')) >= 2, 'KaTeX 수식');
    assert.equal(await countOf('.nb-math .katex-display'), 1);
    assert.equal(await countOf('.nb-table td'), 8);
    assert.equal(await countOf('.nb-chart svg [data-row]'), 4);
    assert.equal(await textOf('.nb-text code'), 'factor');
    assert.equal(await textOf('.nb-text strong'), '2');
    await waitFor(async () => (await frame(`document.querySelector('.nb-image img')?.getAttribute('src')?.slice(0, 15) ?? ''`)) === 'data:image/png;', '그림');
    assert.equal(await countOf('.nb-divider hr'), 1);
    // 닫히지 않은 수식은 그리지 않고 글로 둔다
    assert.match(await frame(`document.querySelectorAll('.nb-text')[1].textContent`), /Bad math \$\\frac\{1\}\{\$ here\./);
    assert.match(await textOf('#status'), /^8 blocks$/);
    await shot('drawn');
  });

  await step('첨삭: AI 의 첨삭이 본문에 색과 번호로, 여백에 카드로 보이고, 위치를 잃은 것은 카드에만 까닭과 함께 보인다', async () => {
    await aiApply([
      { op: 'mark.add', input: { block: 'bk2', kind: 'replace', quote: 'product **2**', text: 'product **2** and sum **-3**', comment: 'Say both.' } },
      { op: 'mark.add', input: { block: 'bk3', kind: 'replace', quote: '(x+1)', text: '(x-1)', comment: 'Sign error.' } },
      { op: 'mark.add', input: { block: 'bk4', kind: 'replace', row: 3, column: 'f(x)', text: '0' } },
      { op: 'mark.add', input: { block: 'bk5', kind: 'comment', row: 4, column: 'f(x)', comment: 'This bar is right.' } },
      { op: 'mark.add', input: { block: 'bk1', kind: 'ink', strokes: [[[-0.02, 0.5], [0.3, -0.2], [0.7, -0.2], [1.02, 0.5], [0.7, 1.2], [0.3, 1.2], [-0.02, 0.5]]] } },
      { op: 'mark.add', input: { block: 'bk2', kind: 'underline', quote: 'Use `factor`' } },
    ]);
    await waitDrawn(await latest());
    assert.equal(await countOf('#margin .card'), 6);
    assert.equal(await countOf('#note .mk-n'), 5, '차트의 값은 번호 없이 테두리로 칠한다');
    // 번호는 읽는 차례다: 제목의 그림 표시가 1, 글의 바꾸기가 2
    assert.deepEqual(await frame(`Object.fromEntries([...document.querySelectorAll('#margin .card')].map((c) => [c.dataset.mark, Number(c.querySelector('.cd-n').textContent)]))`), { mk5: 1, mk1: 2, mk6: 3, mk2: 4, mk3: 5, mk4: 6 });
    assert.equal(await frame(`[...document.querySelectorAll('#note .nb-text .mk-replace[data-mark="mk1"]')].map((x) => x.textContent).join('')`), 'product 2');
    assert.equal(await textOf('#note .nb-text .mk-new'), 'product 2 and sum -3');
    assert.ok((await countOf('#note .nb-math .nmk.mk-replace')) >= 1, '수식의 부분');
    assert.equal(await frame(`document.querySelector('#note td.mk-replace').firstChild.textContent`), '1');
    assert.equal(await countOf('#note .nb-chart .mk-comment'), 1);
    assert.equal(await countOf('#note svg.mk-ink polyline'), 1);
    assert.match(await textOf('#status'), /, 6 open corrections$/);
    assert.match(await frame(`${cardOf('mk2')}.textContent`), /Replace.*\(x\+1\).*\(x-1\).*Sign error\./);
    // 카드는 그 자리 옆에 있다(수식 카드는 글 카드보다 아래)
    assert.ok((await frame(`${cardOf('mk2')}.offsetTop`)) > (await frame(`${cardOf('mk1')}.offsetTop`)));
    // AI 가 글을 바꾸어 밑줄의 글이 없어지면 위치를 잃는다
    await aiApply([{ op: 'block.set', input: { block: 'bk2', text: 'We need two numbers with product **2** and sum $-3$. Factor it.' } }]);
    await waitDrawn(await latest());
    await waitFor(async () => /Lost its place/.test(await frame(`${cardOf('mk6')}?.textContent ?? ''`)), '위치를 잃은 카드');
    assert.equal(await frame(`${cardOf('mk6')}.querySelector('[data-act="accept"]')`), null);
    assert.equal(await frame(`[...document.querySelectorAll('#note .nb-text .mk-replace[data-mark="mk1"]')].map((x) => x.textContent).join('')`), 'product 2', '앞의 첨삭은 그대로 맞는다');
    await shot('marks');
  });

  await step('받아들이기와 버리기: 카드의 버튼이 mark.accept 와 mark.dismiss 를 보내고, 받아들인 고침이 본문에 들어간다', async () => {
    await clickEl(`${cardOf('mk2')}.querySelector('[data-act="accept"]')`, '수식 카드의 받아들이기');
    await waitFor(async () => (await screen()).blocks.find((b) => b.id === 'bk3').tex.includes('(x-1)(x-2)'), '고친 수식');
    await waitDrawn(await latest());
    assert.equal(await frame(`${cardOf('mk2')}`), null);
    await clickEl(`${cardOf('mk6')}.querySelector('[data-act="dismiss"]')`, '잃은 카드의 버리기');
    await waitFor(async () => (await screen()).marks.find((m) => m.id === 'mk6').state === 'dismissed', '버린 첨삭');
    await clickEl(`${cardOf('mk3')}.querySelector('[data-act="accept"]')`, '칸 카드의 받아들이기');
    await waitFor(async () => (await screen()).blocks.find((b) => b.id === 'bk4').rows[2][1] === 0, '고친 칸');
    await waitDrawn(await latest());
    assert.equal(await countOf('#margin .card'), 3);
  });

  await step('글자 고르기: 글을 끌면 원문의 범위(굵게 표시 포함)로 고르고, 옆의 칸에 적어 보내면 read_selection 이 그 글과 mark.add 의 quote 를 알린다', async () => {
    await frame(`document.querySelector('[data-block="bk2"]').scrollIntoView({ block: 'center' })`);
    const a = await wordPoint(`document.querySelector('[data-block="bk2"]')`, 'two', false);
    const b = await wordPoint(`document.querySelector('[data-block="bk2"]')`, 'numbers', true);
    await dragFrom(a, b);
    assert.equal(await talk(), 'Text "two numbers"');
    assert.equal(await countOf('#overlay .pick-rect'), 1);
    const sel = await readSelection();
    assert.match(sel, /1\. Text:\n {3}Text "two numbers" in text bk2/);
    assert.match(sel, /To correct it: mark\.add with block bk2 and quote "two numbers"/);
    await clickEl(mk('#talkSaid'), '말 칸');
    await typeText('Say which two numbers');
    await key('Enter');
    await waitFor(async () => /Sent to the AI/.test(await textOf('#toast')), '보냈다는 알림');
    assert.match(await readSelection(), /Say which two numbers/);
  });

  await step('수식의 부분: 수식을 누르면 그 아래에 LaTeX 원문 띠가 보이고, 띠의 글자를 끌면 수식의 부분을 고른다', async () => {
    await key('Escape');
    await clickEl(mk('[data-block="bk3"] .katex-display'), '수식');
    assert.equal(await talk(), 'Formula');
    await waitFor(() => frame(`!!document.querySelector('[data-block="bk3"] .tex-strip')`), '원문 띠');
    const a = await wordPoint(mk('[data-block="bk3"] .tex-strip'), '(x-1)', false);
    const b = await wordPoint(mk('[data-block="bk3"] .tex-strip'), '(x-2)', true);
    await dragFrom(a, b);
    assert.equal(await talk(), 'Formula part "(x-1)(x-2)"');
    const sel = await readSelection();
    assert.match(sel, /1\. Part of a formula:\n {3}LaTeX "\(x-1\)\(x-2\)" in math bk3/);
  });

  await step('표와 차트: 칸을 누르면 칸, 다시 누르면 행, 열 이름은 열, 차트의 막대는 그 값이고, Ctrl 로 더한다', async () => {
    await key('Escape');
    const cell = `[...document.querySelectorAll('[data-block="bk4"] td')].find((x) => x.dataset.row === '2' && x.dataset.col === 'f(x)')`;
    await clickEl(cell, '칸');
    assert.equal(await talk(), 'Cell: row 2, f(x)');
    await clickEl(cell, '칸');
    assert.equal(await talk(), 'Row 2');
    await clickEl(`[...document.querySelectorAll('[data-block="bk4"] th[data-col]')].find((x) => x.dataset.col === 'x')`, '열 이름', M.ctrl);
    assert.equal(await talk(), '2 selected');
    await clickEl(`document.querySelector('[data-block="bk5"] .tc-series [data-row="3"]')`, '막대', M.ctrl);
    assert.equal(await talk(), '3 selected');
    const sel = await readSelection();
    assert.match(sel, /Row 2 of table bk4 "Values of f" \(2 columns, 4 rows\): x = "1", f\(x\) = "0"/);
    assert.match(sel, /Column "x" \(number\) of table bk4/);
    assert.match(sel, /The drawn value at row 4, column "f\(x\)" of bar chart bk5 "f\(x\)": "2" \(x "3"\); the data is in table bk4/);
    await shot('picks');
  });

  await step('카드 고르기와 Shift: 카드를 누르면 그 첨삭을, Shift 는 사이의 블록들을 고른다', async () => {
    await key('Escape');
    await clickEl(`${cardOf('mk1')}.querySelector('.cd-quote')`, '글 카드');
    assert.equal(await talk(), 'Correction 2');
    await clickEl(mk('[data-block="bk1"]'), '제목');
    await clickEl(mk('[data-block="bk3"] .katex-display'), '수식', M.shift);
    assert.equal(await talk(), '3 selected');
    assert.match(await readSelection(), /1\. Block:\n {3}\(bk1\) heading 1/);
  });

  await step('첨삭 숨기기: 위의 버튼이 본문의 색과 여백의 카드를 감추고 다시 보인다', async () => {
    await key('Escape');
    await clickEl(mk('#marksBtn'), '첨삭 버튼');
    assert.equal(await countOf('#margin .card'), 0);
    assert.equal(await countOf('#note .mk'), 0);
    await clickEl(mk('#marksBtn'), '첨삭 버튼');
    assert.equal(await countOf('#margin .card'), 3);
  });

  await step('AI 가 보인 곳: show_on_screen 의 블록과 첨삭을 AI 색으로 칠하고, 다른 곳을 누르면 지운다', async () => {
    const out = await mcp('show_on_screen', { document: doc, records: ['bk4', 'mk1'], said: 'Here' });
    assert.ok(out.shown >= 1, JSON.stringify(out));
    await waitFor(async () => (await countOf('.ai-show')) === 2, 'AI 가 보인 곳');
    // 위의 띠(호스트가 AI 의 말을 보이는 곳)가 노트의 맨 위를 덮을 수 있어 아래의 블록을 누른다
    // 호스트가 AI 의 말을 보이는 동안 잠깐 기다린 뒤 누른다(바로 누르면 화면이 누름을 받지 못한 적이 있다)
    await sleep(800);
    await clickEl(mk('[data-block="bk8"]'), '아래 글');
    await waitFor(async () => (await countOf('.ai-show')) === 0, '지워진 AI 색');
    await key('Escape');
  });

  await step('HTML 저장: 첨삭을 넣은 혼자 열리는 HTML 한 파일을 만든다. 스크립트가 없고 KaTeX 글꼴과 그림이 안에 든다', async () => {
    await clickEl(mk('#saveBtn'), '저장 버튼');
    await clickEl(mk('#menu [data-save="html"]'), 'HTML');
    const s = await waitFor(async () => { const b = await screen(); return b.outputs.find((o) => o.format === 'html') ? b : null; }, '결과물 html', 20000);
    const o = s.outputs.find((x) => x.format === 'html');
    assert.equal(o.name, 'Quadratic.html');
    const html = (await fileBytes(o.file)).toString('utf8');
    assert.match(html, /^<!doctype html>/);
    assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; font-src data:">/);
    assert.doesNotMatch(html, /<script/i);
    assert.doesNotMatch(html, /https?:\/\/(?!www\.w3\.org)/);
    assert.match(html, /class="katex/);
    assert.match(html, /@font-face/);
    assert.match(html, /<img src="data:image\/png;base64,/);
    assert.match(html, /class="card k-replace"/);
    assert.match(html, /mk-new/);
    assert.doesNotMatch(html, /data-s=|cd-acts/);
    fs.writeFileSync(path.join(tmp, 'saved.html'), html);
  });

  await step('저장한 HTML 을 다른 쪽의 iframe 에 넣어 연다: 그려지고 수식 글꼴을 쓰며 오류가 없다', async () => {
    const outer = path.join(tmp, 'outer.html');
    fs.writeFileSync(outer, '<!doctype html><meta charset="utf-8"><body style="margin:0"><iframe id="f" src="saved.html" style="width:1200px;height:900px;border:0"></iframe>');
    const before = problems.length;
    await send('Page.navigate', { url: `file:///${outer.replace(/\\/g, '/')}` });
    await waitFor(() => inFrame((f) => /saved\.html$/.test(f.url), `document.fonts.status === 'loaded' && document.querySelectorAll('.katex').length >= 2`), '저장한 쪽');
    const r = await inFrame((f) => /saved\.html$/.test(f.url), `(() => { const n = document.querySelector('.note').getBoundingClientRect(); return { w: Math.round(n.width), cards: document.querySelectorAll('.card').length, math: [...document.fonts].some((f) => /KaTeX/.test(f.family) && f.status === 'loaded') }; })()`);
    assert.deepEqual(r, { w: 800, cards: 3, math: true });
    assert.equal(problems.length, before, problems.slice(before).join(' / '));
    await shot('saved-html');
    await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });
    await waitDrawn(await latest());
  });

  await step('PNG 저장: 첨삭을 빼고 저장하면 노트만 담은 PNG 그림(2배)이 생긴다', async () => {
    await clickEl(mk('#saveBtn'), '저장 버튼');
    await clickEl(mk('#withMarks'), '첨삭 넣기 끄기');
    await clickEl(mk('#saveBtn'), '저장 버튼 닫기');
    await clickEl(mk('#saveBtn'), '저장 버튼');
    assert.equal(await frame(`document.getElementById('withMarks').checked`), false);
    await clickEl(mk('#menu [data-save="png"]'), 'PNG');
    const s = await waitFor(async () => { const b = await screen(); return b.outputs.find((o) => o.format === 'png') ? b : null; }, '결과물 png', 30000);
    const o = s.outputs.find((x) => x.format === 'png');
    assert.equal(o.name, 'Quadratic.png');
    const png = await fileBytes(o.file);
    assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
    const w = png.readUInt32BE(16);
    const h = png.readUInt32BE(20);
    assert.equal(w, 1600, '노트 너비 800 의 2배(첨삭 여백 없음)');
    assert.ok(h > 1000, `높이 ${h}`);
    fs.writeFileSync(path.join(tmp, 'saved.png'), png);
    if (shots) fs.copyFileSync(path.join(tmp, 'saved.png'), path.join(shots, 'note-saved.png'));
  });

  await step('펜: 펜으로 그린 표시가 고른 것과 함께 AI 에게 가고 그 아래의 블록을 적는다', async () => {
    await clickEl(mk('[data-mark-pen="button"]'), '펜 버튼');
    const a = await pluginPoint(mk('[data-block="bk4"] table'), '표');
    await dragFrom({ x: a.x - 60, y: a.y - 30 }, { x: a.x + 60, y: a.y + 30 });
    await key('Escape');
    await waitFor(async () => /mark/.test((await talk()) ?? ''), '펜 표시가 칸에 보인다');
    const sel = await readSelection();
    assert.match(sel, /The person drew 1 mark with the pen/);
    assert.match(sel, /over bk4/);
    await clickEl(mk('#talkClear'), '풀기');
  });

  await step('한국어 화면: 호스트가 ko 를 주면 화면 글이 한국어다(노트의 글은 그대로)', async () => {
    const ko = await startCoreServer({ engine, auth, plugins, port: PORT + 2, language: 'ko' });
    try {
      await send('Page.navigate', { url: `${ko.url}/#key=${humanKey}` });
      await waitFor(() => frame(`document.getElementById('talkSaid').placeholder === '여기서 무엇을 바꿀까요?'`), '한국어 말 칸');
      assert.match(await textOf('#status'), /^블록 8개, 열린 첨삭 3개$/);
      assert.match(await frame(`${cardOf('mk1')}.textContent`), /바꾸기/);
      assert.equal(await textOf('.nt-title'), 'Quadratic');
      await shot('ko');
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
