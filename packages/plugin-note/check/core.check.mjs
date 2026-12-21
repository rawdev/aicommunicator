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

  // ---- 그림 층(0.2.0) ----
  /** 화면 안의 요소의 네모(화면 문서의 좌표). */
  const rectOf = (expr) => frame(`(() => { const r = (${expr}).getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`);
  const strokeOnScreen = (id) => `document.querySelector('#note svg.nd-layer g[data-stroke="${id}"]')`;
  const strokesNow = async () => (await screen()).strokes ?? [];

  let mine;
  await step('펜: 마우스로 그린 선 하나가 사람의 층에 저장되고(stroke.add, layer me), 첫 점 아래의 블록에 그 블록의 왼쪽 위에서 잰 점으로 붙는다', async () => {
    await frame(`document.querySelector('[data-block="bk4"]').scrollIntoView({ block: 'center' })`);
    await clickEl(mk('[data-mark-pen="button"]'), '펜 버튼');
    assert.equal(await frame(`getComputedStyle(document.querySelector('.mp-layer')).touchAction`), 'none', '펜을 켜면 쪽이 손가락 아래에서 움직이지 않는다');
    assert.doesNotMatch(await frame(`document.querySelector('[data-mark-pen="panel"]').innerText`), /not saved|Clear marks/);
    const t = await rectOf(mk('[data-block="bk4"] table'));
    const f = await framePos();
    const a = { x: f.x + t.left + 20, y: f.y + t.top + 12 };
    const b = { x: a.x + 140, y: a.y + 40 };
    await dragFrom(a, b);
    await key('Escape');
    mine = await waitFor(async () => (await strokesNow()).find((x) => x.layer === 'me'), '저장된 선');
    assert.equal(mine.block, 'bk4');
    assert.equal(mine.mode, 'free');
    assert.match(mine.created, /^\d{4}-\d\d-\d\dT/);
    const be = await rectOf(mk('[data-block="bk4"]'));
    const want = [a.x - f.x - be.left, a.y - f.y - be.top];
    assert.ok(Math.abs(mine.points[0][0] - want[0]) <= 1.5 && Math.abs(mine.points[0][1] - want[1]) <= 1.5, `첫 점 ${JSON.stringify(mine.points[0])}, 기대 ${JSON.stringify(want)}`);
    const last = mine.points.at(-1);
    assert.ok(Math.abs(last[0] - (want[0] + 140)) <= 2 && Math.abs(last[1] - (want[1] + 40)) <= 2, `끝 점 ${JSON.stringify(last)}`);
    await waitDrawn(await latest());
    assert.equal(await countOf('#note svg.nd-layer g[data-layer="me"]'), 1);
    assert.equal(await frame(`${strokeOnScreen(mine.id)}.querySelector('.nd-badge text').textContent`), '1', '사람의 선에는 번호가 붙는다');
    assert.equal(await frame(`window.getSelection().toString()`), '', '펜으로 그리는 동안 글이 골라지지 않는다');
    await shot('stroke');
  });

  let grown;
  await step('붙은 블록: 위에 긴 블록이 들어오면 선이 블록과 함께 내려간다', async () => {
    const before = { line: await rectOf(strokeOnScreen(mine.id)), block: await rectOf(mk('[data-block="bk4"]')) };
    const ids = new Set((await screen()).blocks.map((b) => b.id));
    await aiApply([{ op: 'block.add', input: { kind: 'text', after: 'bk1', text: 'A long paragraph that pushes everything below it further down the page. '.repeat(8) } }]);
    grown = (await screen()).blocks.find((b) => !ids.has(b.id)).id;
    await waitDrawn(await latest());
    await waitFor(async () => (await rectOf(mk('[data-block="bk4"]'))).top - before.block.top > 60, '아래로 내려간 표');
    const after = { line: await rectOf(strokeOnScreen(mine.id)), block: await rectOf(mk('[data-block="bk4"]')) };
    const moved = after.block.top - before.block.top;
    assert.ok(Math.abs(after.line.top - before.line.top - moved) <= 1, `선 ${after.line.top - before.line.top}, 블록 ${moved}`);
    assert.ok(Math.abs(after.line.left - before.line.left) <= 1);
    assert.deepEqual((await strokesNow()).find((x) => x.id === mine.id).points, mine.points, '저장한 점은 바뀌지 않는다');
  });

  await step('선 고르기: 선을 누르면 그 선을 고르고, read_selection 이 층과 번호, 붙은 블록을 알리며, 고른 블록은 화면의 크기를 지닌다', async () => {
    const p = await frame(`(() => { const l = ${strokeOnScreen(mine.id)}.querySelector('.nd-line'); const pt = l.points.getItem(Math.floor(l.points.numberOfItems / 2)); const m = l.getScreenCTM(); return { x: pt.x * m.a + m.e, y: pt.y * m.d + m.f }; })()`);
    const f = await framePos();
    await clickAt({ x: f.x + p.x, y: f.y + p.y });
    assert.equal(await talk(), 'My drawing 1');
    assert.equal(await frame(`document.getElementById('talkDelete').hidden`), false);
    const sel = await readSelection();
    assert.match(sel, new RegExp(`1\\. Drawing:\\n {3}${mine.id} \\(the person's drawing 1\\): .* on the person's layer\\n {3}It is on table bk4`));
    await clickEl(mk('[data-block="bk1"]'), '제목', M.ctrl);
    assert.match(await readSelection(), /On the screen it is 704 x \d+ px/);
    await key('Escape');
  });

  let aiStroke;
  await step('층: AI 의 선은 AI 층에 그려지고, 층 버튼으로 층마다 감추고 보이며, 감춘 것은 다시 열어도 남는다(보기 값)', async () => {
    await aiApply([{ op: 'stroke.add', input: { layer: 'ai', strokes: [{ block: 'bk1', color: '#1971c2', width: 4, mode: 'lines', closed: true, points: [[-10, -6], [400, -6], [400, 44], [-10, 44]] }] } }]);
    await waitDrawn(await latest());
    aiStroke = (await strokesNow()).find((x) => x.layer === 'ai');
    assert.equal(await countOf('#note svg.nd-layer g[data-layer="ai"] polygon.nd-line'), 1);
    assert.equal(await countOf('#note svg.nd-layer g[data-layer="ai"] .nd-badge'), 0, 'AI 의 선에는 번호가 없다');
    await clickEl(mk('#layersBtn'), '층 버튼');
    await clickEl(mk('#layers input[data-layer="ai"]'), 'AI 층 끄기');
    assert.equal(await countOf('#note svg.nd-layer g[data-layer="ai"]'), 0);
    assert.equal(await countOf('#note svg.nd-layer g[data-layer="me"]'), 1);
    await send('Page.reload');
    await waitDrawn(await latest());
    await waitFor(async () => (await countOf('#note svg.nd-layer g[data-layer="me"]')) === 1, '다시 연 화면의 내 선');
    await sleep(300);
    assert.equal(await countOf('#note svg.nd-layer g[data-layer="ai"]'), 0, '감춘 층은 다시 열어도 감춰져 있다');
    await clickEl(mk('#layersBtn'), '층 버튼');
    assert.equal(await frame(`document.querySelector('#layers input[data-layer="ai"]').checked`), false);
    await clickEl(mk('#layers input[data-layer="ai"]'), 'AI 층 켜기');
    await clickEl(mk('#layers input[data-layer="me"]'), '내 층 끄기');
    assert.equal(await countOf('#note svg.nd-layer g[data-layer="ai"]'), 1);
    assert.equal(await countOf('#note svg.nd-layer g[data-layer="me"]'), 0);
    await clickEl(mk('#layers input[data-layer="me"]'), '내 층 켜기');
    assert.equal(await countOf('#note svg.nd-layer g.nd-stroke'), 2);
    await key('Escape');
  });

  await step('저장: "그림 넣기" 를 켜면 HTML 과 PNG 에 선이 들어가고, 끄면 빠진다. 저장한 HTML 에는 스크립트가 없다', async () => {
    const before = (await screen()).outputs.length;
    const saveOne = async (format, drawings, n) => {
      // 앞의 파일을 작업 폴더에 두는 일이 끝나야 다음 저장을 받는다
      await waitFor(async () => !(await frame(`document.getElementById('status').dataset.busy`)), '앞의 저장이 끝남', 30000);
      await clickEl(mk('#saveBtn'), '저장 버튼');
      if ((await frame(`document.getElementById('withDrawings').checked`)) !== drawings) await clickEl(mk('#withDrawings'), '그림 넣기');
      assert.equal(await frame(`document.getElementById('withDrawings').checked`), drawings);
      await clickEl(mk(`#menu [data-save="${format}"]`), format);
      const s = await waitFor(async () => { const b = await screen(); return b.outputs.length >= n ? b : null; }, `결과물 ${n}`, 30000);
      return fileBytes(s.outputs.at(-1).file);
    };
    const htmlWith = (await saveOne('html', true, before + 1)).toString('utf8');
    assert.match(htmlWith, /<svg class="nd-layer"/);
    assert.equal((htmlWith.match(/<g class="nd-stroke/g) ?? []).length, 2);
    assert.doesNotMatch(htmlWith, /<script|data-stroke=|nd-hit|nd-badge/i);
    const htmlWithout = (await saveOne('html', false, before + 2)).toString('utf8');
    assert.doesNotMatch(htmlWithout, /nd-layer"|nd-stroke/);
    const pngWithout = await saveOne('png', false, before + 3);
    const pngWith = await saveOne('png', true, before + 4);
    for (const png of [pngWith, pngWithout]) assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
    assert.equal(pngWith.readUInt32BE(16), pngWithout.readUInt32BE(16), '그림을 넣어도 크기는 같다');
    assert.equal(pngWith.readUInt32BE(20), pngWithout.readUInt32BE(20));
    assert.notDeepEqual(pngWith, pngWithout, '그림을 넣은 PNG 는 다르다');
    if (shots) fs.writeFileSync(path.join(shots, 'note-saved-drawings.png'), pngWith);
  });

  await step('블록을 잃은 선: 블록을 지우면 선은 그려지지 않고 층 메뉴에 수가 보이며, 내 것은 지울 수 있다. AI 의 선은 사람이 지우지 못한다', async () => {
    await aiApply([{ op: 'stroke.attach', input: { layer: 'ai', stroke: aiStroke.id, block: grown } }]);
    await aiApply([{ op: 'block.remove', input: { block: grown } }]);
    await waitDrawn(await latest());
    assert.equal(await countOf('#note svg.nd-layer g[data-layer="ai"]'), 0);
    assert.equal((await strokesNow()).find((x) => x.id === aiStroke.id).lost, true);
    await clickEl(mk('#layersBtn'), '층 버튼');
    assert.match(await textOf('#layers'), /1 drawing lost its block/);
    assert.equal(await countOf('#layers [data-act="lost"]'), 0, '잃은 것은 AI 의 선뿐이라 지우기 버튼이 없다');
    await key('Escape');
    // 사람의 선을 고르고 Delete 로 지운다
    const p = await frame(`(() => { const l = ${strokeOnScreen(mine.id)}.querySelector('.nd-line'); const pt = l.points.getItem(Math.floor(l.points.numberOfItems / 2)); const m = l.getScreenCTM(); return { x: pt.x * m.a + m.e, y: pt.y * m.d + m.f }; })()`);
    const f = await framePos();
    await clickAt({ x: f.x + p.x, y: f.y + p.y });
    assert.equal(await talk(), 'My drawing 1');
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46, nativeVirtualKeyCode: 46 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46, nativeVirtualKeyCode: 46 });
    await waitFor(async () => !(await strokesNow()).some((x) => x.layer === 'me'), '지운 내 선');
    assert.equal((await strokesNow()).length, 1, 'AI 의 선은 남는다');
    await aiApply([{ op: 'stroke.attach', input: { layer: 'ai', stroke: aiStroke.id, block: 'bk2' } }]);
    await waitDrawn(await latest());
    assert.equal(await countOf('#note svg.nd-layer g[data-layer="ai"]'), 1, 'AI 가 다시 붙인 선이 보인다');
  });

  /** 선 하나의 가운데쯤(호스트 문서의 좌표). 그 선이 보이게 쪽을 민다. */
  const strokePoint = async (id) => {
    await frame(`${strokeOnScreen(id)}.scrollIntoView({ block: 'center' })`);
    const p = await frame(`(() => { const l = ${strokeOnScreen(id)}.querySelector('.nd-line'); const pt = l.points.getItem(Math.floor(l.points.numberOfItems / 2)); const m = l.getScreenCTM(); return { x: pt.x * m.a + m.e, y: pt.y * m.d + m.f }; })()`);
    const f = await framePos();
    return { x: f.x + p.x, y: f.y + p.y };
  };
  const ctrlKey = async (k) => {
    const code = `Key${k.toUpperCase()}`;
    const vk = k.toUpperCase().charCodeAt(0);
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: M.ctrl });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: M.ctrl });
    await sleep(200);
  };
  const mineNow = async () => (await strokesNow()).filter((x) => x.layer === 'me').map((x) => x.id).sort();
  /** 펜을 켜고 표 위에 마우스로 선 하나를 긋고 펜을 끈다. dy 는 표의 위에서 잰 높이다. */
  const drawOnTable = async (dy) => {
    const before = await mineNow();
    await frame(`document.querySelector('[data-block="bk4"]').scrollIntoView({ block: 'center' })`);
    await clickEl(mk('[data-mark-pen="button"]'), '펜 버튼');
    const t = await rectOf(mk('[data-block="bk4"] table'));
    const f = await framePos();
    const a = { x: f.x + t.left + 10, y: f.y + t.top + dy };
    await dragFrom(a, { x: a.x + 150, y: a.y + 8 });
    await key('Escape');
    const id = await waitFor(async () => (await mineNow()).find((x) => !before.includes(x)), '새 선');
    await waitDrawn(await latest());
    return id;
  };

  await step('여러 선: Ctrl 로 내 선 둘과 AI 의 선을 함께 골라 보내고, 휴지통 버튼으로 내 것만 지우며, Ctrl+Z 가 되돌린다. 내 그림 모두 지우기는 두 번 눌러야 지운다', async () => {
    const one = await drawOnTable(14);
    const two = await drawOnTable(70);
    const aiId = (await strokesNow()).find((x) => x.layer === 'ai').id;
    await clickAt(await strokePoint(one));
    await clickAt(await strokePoint(two), M.ctrl);
    await clickAt(await strokePoint(aiId), M.ctrl);
    assert.equal(await talk(), '3 selected');
    assert.equal(await frame(`document.getElementById('talkDelete').title`), 'Delete my 2 selected drawings');
    await clickEl(mk('#talkSaid'), '말 칸');
    await typeText('What do these lines show');
    await key('Enter');
    await waitFor(async () => /Sent to the AI/.test(await textOf('#toast')), '보냈다는 알림');
    const sel = await readSelection();
    assert.equal((sel.match(/^\d+\. Drawing:/gm) ?? []).length, 3, sel);
    assert.match(sel, new RegExp(`${one} \\(the person's drawing \\d\\)`));
    assert.match(sel, new RegExp(`${aiId}: .* on the AI's layer`));
    assert.match(sel, /What do these lines show/);
    // 휴지통 버튼: 고른 것 가운데 내 선만 지운다
    await clickEl(mk('#talkDelete'), '휴지통 버튼');
    await waitFor(async () => (await mineNow()).length === 0, '지운 내 선 둘');
    assert.ok((await strokesNow()).some((x) => x.id === aiId), 'AI 의 선은 남는다');
    await waitDrawn(await latest());
    assert.equal(await talk(), 'Drawing by the AI', 'AI 의 선만 고른 채로 남는다');
    assert.equal(await frame(`document.getElementById('talkDelete').hidden`), true);
    // Ctrl+Z: 지운 둘이 한 번에 돌아온다
    await ctrlKey('z');
    await waitFor(async () => JSON.stringify(await mineNow()) === JSON.stringify([one, two].sort()), '되돌린 내 선 둘');
    await waitDrawn(await latest());
    assert.equal(await countOf('#note svg.nd-layer g.nd-stroke[data-layer="me"]'), 2);
    await key('Escape');
    // 내 그림 모두 지우기: 한 번 누르면 묻기만 하고, 다시 누르면 지운다
    await clickEl(mk('#layersBtn'), '층 버튼');
    await clickEl(mk('#layers [data-act="clear"]'), '내 그림 모두 지우기');
    assert.equal(await textOf('#layers [data-act="clear"]'), 'Press again to delete all 2 of my drawings');
    await sleep(300);
    assert.equal((await mineNow()).length, 2, '한 번 눌러서는 지우지 않는다');
    await clickEl(mk('#layers [data-act="clear"]'), '한 번 더');
    await waitFor(async () => (await mineNow()).length === 0, '비운 내 층');
    assert.ok((await strokesNow()).some((x) => x.id === aiId));
    await key('Escape');
    await ctrlKey('z');
    await waitFor(async () => (await mineNow()).length === 2, '되돌린 내 층');
    // 선 하나를 그리고 Ctrl+Z 하면 그 선만 없어진다
    const three = await drawOnTable(110);
    assert.equal((await mineNow()).length, 3);
    await ctrlKey('z');
    await waitFor(async () => !(await mineNow()).includes(three), '되돌린 새 선');
    assert.deepEqual(await mineNow(), [one, two].sort());
    await waitDrawn(await latest());
    assert.equal(await countOf(`#note g[data-stroke="${three}"]`), 0);
  });

  await step('데스크톱: 틀이 넓으면 쪽을 줄이지 않는다', async () => {
    assert.equal(await frame(`getComputedStyle(document.getElementById('sheet')).transform`), 'none');
    assert.equal(await frame(`document.getElementById('page').classList.contains('fit')`), false);
  });

  // 장치 흉내 전에 데스크톱에서 카드와 그 첨삭의 높이 차이를 잰다. 줄인 쪽에서는 같은 차이가 비율만큼 줄어야 한다
  const cardGap = (id) => frame(`(() => { const c = document.querySelector('#margin .card[data-mark="${id}"]'); const m = document.querySelector('#note [data-mark="${id}"]'); return c && m ? c.getBoundingClientRect().top - m.getBoundingClientRect().top : null; })()`);
  const gaps = {};
  for (const id of ['mk1', 'mk5']) gaps[id] = await cardGap(id).catch(() => null);

  const scales = [];
  await step('휴대폰: 좁은 틀에서는 800px 쪽을 너비에 맞게 줄여 보이고, 손가락으로 그린 점, 글자 고르기, 칸 고르기, 여백의 카드, 말하는 칸이 맞으며, 펜을 끄면 두 손가락 확대를 막지 않는다', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    try {
      await send('Page.reload');
      await waitDrawn(await latest());
      await sleep(300);
      // 줄인 비율과 쪽 전체가 보이는지
      const fit = await frame(`(() => { const p = document.getElementById('page'); const n = document.getElementById('note'); const pr = p.getBoundingClientRect(); const r = n.getBoundingClientRect(); return { k: r.width / n.offsetWidth, room: p.clientWidth, left: r.left - pr.left, right: r.right - pr.left, fit: p.classList.contains('fit') }; })()`);
      assert.ok(fit.fit && fit.k < 1, `줄여 보인다 ${JSON.stringify(fit)}`);
      assert.ok(Math.abs(fit.k - (fit.room - 16) / 800) < 0.01, `비율은 틀의 너비에 맞춘 것이다 ${JSON.stringify(fit)}`);
      assert.ok(fit.left >= 0 && fit.right <= fit.room + 1, `쪽의 너비가 모두 보인다 ${JSON.stringify(fit)}`);
      const k = fit.k;
      // 여백의 카드는 그 첨삭과 같은 높이 관계를 비율만큼 줄여 지닌다
      for (const id of ['mk1', 'mk5']) {
        assert.ok(typeof gaps[id] === 'number', `데스크톱에서 잰 ${id} 카드`);
        const g = await cardGap(id);
        assert.ok(Math.abs(g - gaps[id] * k) <= 2, `${id} 카드의 높이 ${g}, 기대 ${gaps[id] * k}`);
      }
      // 칸 고르기
      const cell = `[...document.querySelectorAll('[data-block="bk4"] td')].find((x) => x.dataset.row === '2' && x.dataset.col === 'f(x)')`;
      await clickEl(cell, '칸');
      assert.equal(await talk(), 'Cell: row 2, f(x)');
      // 말하는 칸은 줄지 않고 틀 안에 있다
      const tk = await frame(`(() => { const t = document.getElementById('talk'); const r = t.getBoundingClientRect(); const p = document.getElementById('page').getBoundingClientRect(); return { w: r.width, ow: t.offsetWidth, left: r.left - p.left, right: r.right - p.left, room: document.getElementById('page').clientWidth }; })()`);
      assert.ok(Math.abs(tk.w - tk.ow) < 0.5 && tk.left >= 0 && tk.right <= tk.room + 1, `말하는 칸 ${JSON.stringify(tk)}`);
      await key('Escape');
      // 글자 고르기: 끈 글자와 겹친 네모가 같은 곳에 있다
      await frame(`document.querySelector('[data-block="bk2"]').scrollIntoView({ block: 'center' })`);
      // 줄인 쪽의 글자는 좁아서, 첫 글자와 끝 글자의 안쪽 4분의 1 에서 끈다
      const charAt = async (word, end) => {
        const q = await frame(`(() => {
          const w = document.createTreeWalker(document.querySelector('[data-block="bk2"]'), NodeFilter.SHOW_TEXT);
          for (let n = w.nextNode(); n; n = w.nextNode()) {
            const i = n.data.indexOf(${JSON.stringify(word)});
            if (i < 0) continue;
            const r = document.createRange();
            const at = ${end ? `i + ${word.length} - 1` : 'i'};
            r.setStart(n, at);
            r.setEnd(n, at + 1);
            const c = r.getBoundingClientRect();
            return { x: ${end ? 'c.right - c.width / 4' : 'c.left + c.width / 4'}, y: c.top + c.height / 2, edge: ${end ? 'c.right' : 'c.left'} };
          }
          return null;
        })()`);
        const f = await framePos();
        return { x: f.x + q.x, y: f.y + q.y, edge: f.x + q.edge };
      };
      const a = await charAt('two', false);
      const b = await charAt('numbers', true);
      await dragFrom(a, b);
      assert.equal(await talk(), 'Text "two numbers"');
      const over = await frame(`(() => { const r = document.querySelector('#overlay .pick-rect').getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width }; })()`);
      const f0 = await framePos();
      assert.ok(Math.abs(over.left - (a.edge - f0.x)) <= 1.5 && Math.abs(over.left + over.width - (b.edge - f0.x)) <= 1.5, `고른 글자의 네모 ${JSON.stringify(over)}, 글자 ${a.edge - f0.x}~${b.edge - f0.x}`);
      await key('Escape');
      await shot('phone-fit');

      // 두 손가락 확대는 브라우저가 정한다. 이 검사의 headless Edge 에서는 CDP 의 두 손가락 몸짓(Input.synthesizePinchGesture)이 호스트의 위쪽 막대에서도 쪽을 키우지 않아
      // 몸짓으로는 확인하지 못한다. 대신 확대를 정하는 값을 본다: 펜이 꺼져 있으면 손가락 아래의 요소들이 모두 touch-action auto 이고 펜의 층은 누름을 받지 않는다
      const touchChain = (sel) => frame(`(() => { const out = []; for (let e = document.querySelector(${JSON.stringify(sel)}); e; e = e.parentElement) out.push(getComputedStyle(e).touchAction); return out; })()`);
      for (const ta of await touchChain('[data-block="bk2"]')) assert.equal(ta, 'auto', '펜이 꺼져 있으면 노트 위에서 두 손가락 확대와 밀기를 막지 않는다');
      assert.equal(await frame(`getComputedStyle(document.querySelector('.mp-layer')).pointerEvents`), 'none', '펜이 꺼져 있으면 펜의 층은 누름을 받지 않는다');

      const touch = async (pts) => {
        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pts[0].x, y: pts[0].y }] });
        for (const q of pts.slice(1)) await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: q.x, y: q.y }] });
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await sleep(300);
      };
      // 손가락이 닿은 곳은 화면 안에서 받은 pointer 의 clientX, clientY 로 잰다. 장치 흉내(mobile)에서는 CDP 의 터치 좌표가 화면 안의 좌표와 어긋날 수 있어서다(Edge 에서 세로로 약 69px)
      const drawAt = async (what, scale) => {
        const before = (await strokesNow()).filter((x) => x.layer === 'me').length;
        await frame(`document.querySelector('[data-block="bk3"]').scrollIntoView({ block: 'center' })`);
        await sleep(200);
        if (!(await frame(`document.querySelector('[data-mark-pen="button"]').getAttribute('aria-pressed') === 'true'`))) await clickEl(mk('[data-mark-pen="button"]'), '펜 버튼', 0);
        await sleep(200);
        const pos = await framePos();
        const be = await rectOf(mk('[data-block="bk3"]'));
        const s0 = { x: pos.x + Math.max(be.left, 0) + 10, y: pos.y + (await frame('innerHeight')) / 2 };
        const scroll0 = await frame(`[document.getElementById('page').scrollTop, document.getElementById('page').scrollLeft]`);
        await frame(`(() => { window.__touch = []; const keep = (e) => window.__touch.push([e.type, e.pointerType, e.clientX, e.clientY]); document.addEventListener('pointerdown', keep, true); document.addEventListener('pointerup', keep, true); })()`);
        await touch(Array.from({ length: 8 }, (_, i) => ({ x: s0.x + i * 12, y: s0.y + i * 10 })));
        assert.deepEqual(await frame(`[document.getElementById('page').scrollTop, document.getElementById('page').scrollLeft]`), scroll0, `${what}: 손가락으로 그리는 동안 쪽이 움직이지 않는다`);
        const seen = await frame('window.__touch');
        const down = seen.find((e) => e[0] === 'pointerdown');
        const up = seen.find((e) => e[0] === 'pointerup');
        assert.ok(down && down[1] === 'touch' && up, `${what}: 손가락 누름 ${JSON.stringify(seen)}`);
        const got = await waitFor(async () => { const l = (await strokesNow()).filter((x) => x.layer === 'me'); return l.length > before ? l.at(-1) : null; }, `${what}: 저장된 선(알림 ${await textOf('#toast')})`);
        // 첫 점이 닿은 블록에 붙고, 블록 안의 점(px)은 화면의 거리를 줄어든 비율로 나눈 것이다
        const at = await frame(`(() => { const r = document.querySelector('[data-block="${got.block}"]').getBoundingClientRect(); return { left: r.left, top: r.top, bottom: r.bottom }; })()`);
        // 블록 사이의 틈에서 누르면 가장 가까운 블록에 붙는다(틈은 줄인 쪽에서 30px 보다 좁다)
        assert.ok(down[3] >= at.top - 30 && down[3] <= at.bottom + 30, `${what}: 누른 곳 ${down[3]}, 붙은 블록 ${got.block} ${JSON.stringify(at)}`);
        const want = [(down[2] - at.left) / scale, (down[3] - at.top) / scale];
        assert.ok(Math.abs(got.points[0][0] - want[0]) <= 1.5 && Math.abs(got.points[0][1] - want[1]) <= 1.5, `${what}: 첫 점 ${JSON.stringify(got.points[0])}, 기대 ${JSON.stringify(want)}`);
        const end = got.points.at(-1);
        const wantEnd = [(up[2] - at.left) / scale, (up[3] - at.top) / scale];
        assert.ok(Math.abs(end[0] - wantEnd[0]) <= 2.5 && Math.abs(end[1] - wantEnd[1]) <= 2.5, `${what}: 끝 점 ${JSON.stringify(end)}, 기대 ${JSON.stringify(wantEnd)}`);
        assert.ok(Math.abs(wantEnd[0] - want[0] - (7 * 12) / scale) <= 2.5, `${what}: 줄어든 쪽에서는 같은 손가락 거리가 더 긴 선이다`);
        return got;
      };
      await drawAt('너비에 맞춰 줄인 쪽', k);
      await shot('phone');
      // 펜이 켜져 있으면 펜의 층이 누름을 받고 손가락 몸짓을 막는다
      assert.equal(await frame(`getComputedStyle(document.querySelector('.mp-layer')).touchAction`), 'none');
      assert.notEqual(await frame(`getComputedStyle(document.querySelector('.mp-layer')).pointerEvents`), 'none');
      await key('Escape');
      // 다른 비율에서도 점이 맞는다: 세워 든 태블릿의 너비(768px)
      await send('Emulation.setDeviceMetricsOverride', { width: 768, height: 1024, deviceScaleFactor: 2, mobile: true });
      await send('Page.reload');
      await waitDrawn(await latest());
      await sleep(300);
      const k2 = await frame(`(() => { const n = document.getElementById('note'); return n.getBoundingClientRect().width / n.offsetWidth; })()`);
      assert.ok(k2 < 1 && Math.abs(k2 - k) > 0.05, `태블릿의 비율 ${k2}, 휴대폰 ${k}`);
      await drawAt('태블릿 너비에 맞춰 줄인 쪽', k2);
      await shot('tablet');
      await key('Escape');
      scales.push(k, k2);
    } finally {
      await send('Emulation.setTouchEmulationEnabled', { enabled: false });
      await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
      await send('Page.reload');
      await waitDrawn(await latest());
    }
  });

  await step('데스크톱으로 돌아오면 쪽을 다시 줄이지 않는다', async () => {
    await sleep(300);
    if (scales.length) results.push(`(줄인 비율: 휴대폰 390px ${scales[0].toFixed(3)}, 태블릿 768px ${scales[1].toFixed(3)})`);
    assert.equal(await frame(`getComputedStyle(document.getElementById('sheet')).transform`), 'none');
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
