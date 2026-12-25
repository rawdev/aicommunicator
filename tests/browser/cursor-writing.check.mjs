// 사람이 플러그인 화면에 글을 쓰는 동안 커서가 AI 에게 가도 쓰던 글이 남는지(cursor.md 14절 3번) 실제 코어와 브라우저로 본다. npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/cursor-writing.check.mjs
// 이야기, Process Log, AI Discussion 의 화면에서 칸을 눌러 쓰고, AI 가 커서를 가져가 두 번 저장하고 돌려준 뒤 그 글을 저장한다. 다시 올려야 하는 때([완료],
// [허락], 화면 안에 들어간 적 없음)도 본다. 임시 데이터 폴더와 포트 0 으로 코어를 이 프로세스에 켠다. AI 대화는 흉내(MCP 연결)다. Edge 나 Chrome 이
// 필요하다. 다른 곳에 있으면 AIC_BROWSER 에 경로를 적는다. 화면 사진은 AIC_SHOTS 폴더에 남긴다.
import '../test-env.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newAiConnection } from '../../packages/core/src/host/start-guide.ts';
import { startCore } from '../../packages/core/src/start.ts';

process.env.AIC_NO_BROWSER = '1';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BROWSERS = [
  process.env.AIC_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const browserPath = BROWSERS.find((p) => fs.existsSync(p));
if (!browserPath) {
  console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다');
  process.exit(2);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-cursor-writing-check-'));
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(shots, { recursive: true });
const connection = newAiConnection();
const core = await startCore({
  port: 0,
  data: path.join(tmp, 'data'),
  language: 'ko',
  pluginDirs: [path.join(root, 'packages')],
  watchCommand: 'aic-test watch',
  aiConnection: connection,
  openScreen: () => true,
  log: () => {},
  error: () => {},
});
const profile = path.join(tmp, 'profile');
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-features=BackForwardCache', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--window-size=1300,900', 'about:blank'], { stdio: 'ignore' });

let exitCode = 0;
let passed = 0;
let ws = null;
let id = 0;
const waiting = new Map();
const problems = [];

let frame = null; // 플러그인 화면(따로 도는 sandbox iframe)의 세션
function send(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const i = ++id;
    waiting.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}
async function waitFor(fn, what, ms = 10000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(60);
  }
  throw new Error(`기다리다 끝남: ${what}${last ? ` (${last.message})` : ''}`);
}
async function hostEval(expression, session) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function click(selector) {
  await waitFor(() => hostEval(`document.querySelector(${JSON.stringify(selector)})?.getClientRects().length > 0`), selector);
  await hostEval(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'nearest' })`);
  const p = await hostEval(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
}
const text = (selector) => hostEval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e && e.getClientRects().length ? e.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`);
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `cursor-writing-${name}.png`), Buffer.from(r.data, 'base64'));
}
const WIDE = { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false };
const size = (s) => send('Emulation.setDeviceMetricsOverride', s);
async function step(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`통과  ${name}`);
  } catch (e) {
    exitCode = 1;
    console.log(`실패  ${name}: ${e.message}`);
    await shot(`실패-${name.slice(0, 5)}`).catch(() => {});
  }
}

const http = async (p, body, key = core.keys.human) => {
  const res = await fetch(core.url + p, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return res.json();
};
const uuid = (n) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
/** AI 대화 하나의 흉내. 대화의 번호는 머리글로 싣는다. */
async function chat(name, extra) {
  const headers = { authorization: `Bearer ${core.keys.ai}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...extra };
  let n = 0;
  const rpc = (method, params, note = false) => fetch(`${core.url}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', ...(note ? {} : { id: ++n }), method, params }) });
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '1' } });
  headers['mcp-session-id'] = init.headers.get('mcp-session-id');
  await init.text();
  await (await rpc('notifications/initialized', {}, true)).text();
  return async (tool, args) => {
    const raw = await (await rpc('tools/call', { name: tool, arguments: args })).text();
    const j = JSON.parse(raw.startsWith('{') ? raw : /^data: (.*)$/m.exec(raw)[1]);
    const out = j.result.content.map((c) => c.text ?? '').join('\n');
    return out.startsWith('{') ? JSON.parse(out) : out;
  };
}
let seq = 0;
const base = async (doc) => (await http(`/api/documents/${doc}/instances`)).latest;

try {
  const port = await waitFor(() => fs.existsSync(path.join(profile, 'DevToolsActivePort')) && fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0], '브라우저', 15000);
  const tab = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page'), '탭');
  ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    }
    if (m.method === 'Target.attachedToTarget' && m.params.targetInfo.type === 'iframe') {
      frame = m.params.sessionId;
      send('Runtime.enable', {}, frame).catch(() => {});
    }
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  };
  await send('Runtime.enable');
  await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
  await send('Page.enable');
  await size(WIDE);

  const ai = await chat('claude-code', { 'x-aic-chat': uuid(1) });
  const ops = (doc, steps, extra = {}) => base(doc).then((rev) => ai('apply_operation', { document: doc, request_id: `c-${(seq += 1)}`, base_revision: rev, steps, ...extra }));
  const ok = (r) => assert.equal(r.ok, true, JSON.stringify(r));
  const done = (doc) => ai('read_changes', { document: doc, done: true });
  const cursor = async (doc) => (await http(`/api/documents/${doc}/instances`)).cursor;
  const toAi = (on) => http('/api/settings/cursor', { toAi: on });
  const inFrame = (expression) => hostEval(expression, frame);
  /** 플러그인 화면의 요소를 실제로 누른다. 호스트의 초점도 그 iframe 으로 간다. */
  const press = async (find) => {
    const p = await waitFor(() => inFrame(`(() => { const e = ${find}; if (!e || !e.getClientRects().length) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`), find);
    const at = await hostEval(`(() => { const r = document.getElementById('view').getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: at.x + p.x, y: at.y + p.y, button: 'left', clickCount: 1 });
  };
  const button = (label) => `[...document.querySelectorAll('button')].find((b) => b.textContent === '${label}' && b.getClientRects().length)`;
  const type = async (field, words) => {
    await waitFor(() => inFrame(`!!${field}`), field);
    await press(field);
    await send('Input.insertText', { text: words });
    await waitFor(async () => (await inFrame(`${field}.value`)) === words, '쓴 글');
  };
  /** 화면을 다시 올리면 이 표시가 없어진다. */
  const mark = () => inFrame('window.__same = true');
  const same = () => inFrame('window.__same === true');
  const open = async (plugin, title, steps) => {
    const s = await ai('create_document', { title, plugin });
    const doc = (await http(`/api/starts/${encodeURIComponent(s.start)}/choose`, { title: s.title })).start.document;
    if (steps) ok(await ops(doc, steps, { done: true }));
    frame = null;
    // 이 탭이 기억한 앞의 작업 대신 방금 만든 작업을 연다
    await hostEval('sessionStorage.clear()').catch(() => {});
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${core.url}/#key=${core.keys.human}` });
    await waitFor(() => hostEval(`document.getElementById('workTitle')?.textContent === ${JSON.stringify(title)} && !document.getElementById('view').hidden`), '작업이 열림', 20000);
    await waitFor(() => frame && inFrame(`document.querySelectorAll('button').length > 0`), '플러그인 화면');
    await sleep(600);
    await mark();
    return doc;
  };
  /** [고치기]. 커서를 쥔 줄이 나와 화면이 아래로 밀린 뒤에 돌아온다. */
  const take = async (doc) => {
    await click('#cursorBtn');
    await waitFor(async () => (await cursor(doc)).holder === 'human' && (await text('#cursorNote')) !== '', '사람이 쥠');
    await sleep(500);
  };
  const NOTE = /AI 가 고치고 있습니다\. 쓰던 글은 이 화면에 남아 있습니다\./;

  const PLUGINS = [
    {
      name: '이야기', id: 'aic.story',
      start: async () => press(button('+ 장면')), field: `document.querySelector('textarea[data-editor]')`,
      save: async (field) => { await press(field); for (const t of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type: t, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(t === 'keyDown' ? { text: '\r' } : {}) }); },
      write: (n) => [{ op: 'row.add', input: { list: 'scene', lines: [`AI 의 장면 ${n}`] } }],
    },
    {
      name: 'Process Log', id: 'aic.process-log',
      start: async () => press(button('+ 메모')), field: `document.querySelector('[data-field="title"]')`,
      save: async () => press(button('더하기')),
      write: (n) => [{ op: 'log.add', input: { title: `AI 의 메모 ${n}`, decided: '정한 것' } }],
      // 이 플러그인은 제목과 정한 것이 모두 있어야 저장한다
      more: async () => { await press(`document.querySelector('[data-field="decided"]')`); await send('Input.insertText', { text: '사람이 정한 것' }); },
    },
    {
      name: 'AI Discussion', id: 'aic.chat-summary',
      setup: [{ op: 'topic.add', as: '$t', input: { title: '모바일 앱' } }, { op: 'summary.set', input: { topic: '$t', conclusion: '아직 없음', agreed: [] } }],
      start: async () => {}, field: `document.querySelector('.opinion textarea')`,
      save: async () => press(button('보내기')),
      write: (n) => [{ op: 'summary.set', input: { topic: 'tp1', conclusion: `AI 의 정리 ${n}`, agreed: [] } }],
    },
  ];
  const saved = async (doc, words) => JSON.stringify((await http(`/api/documents/${doc}/concept`)).body).includes(words);

  for (const p of PLUGINS) {
    for (const how of ['빈 커서', '설정으로 넘어감']) {
      await step(`${p.name}, ${how}: 쓰는 중에 AI 가 두 번 저장하고 돌려줘도 글이 남고 저장된다`, async () => {
        let words = `쓰던 글 ${how}`;
        await toAi(how !== '빈 커서');
        const doc = await open(p.id, `${p.name} ${how}`, p.setup);
        if (how !== '빈 커서') {
          await take(doc);
        }
        await p.start();
        await type(p.field, words);
        if (p.more) await p.more();
        const written = () => inFrame(`${p.field}?.value`);
        ok(await ops(doc, p.write(1)));
        await waitFor(async () => /작업 중/.test(await text('#band')), 'AI 작업 중 띠');
        ok(await ops(doc, p.write(2)));
        await waitFor(() => inFrame(`document.body.innerText.includes(${JSON.stringify(p.write(2)[0].input.title ?? p.write(2)[0].input.conclusion ?? p.write(2)[0].input.lines[0])})`), 'AI 의 둘째 글이 보임');
        assert.deepEqual([await same(), await written()], [true, words], '다시 올리지 않고 글이 남는다');
        assert.match(await text('#band'), NOTE);
        // 칸을 다시 누르지 않아도 이어 쓴다. Process Log 는 정한 것 칸에 초점이 있다
        await send('Input.insertText', { text: ' 이어서' });
        const last = p.more ? `document.querySelector('[data-field="decided"]')` : p.field;
        await waitFor(async () => /이어서$/.test(await inFrame(`${last}.value`)), '이어 쓴 글');
        words = await written();
        await shot(`${p.name}-${how}-1-AI-작업-중`);
        // AI 가 쥔 동안 저장하면 코어가 거절하고 요청으로 접수한다. 글은 남는다
        await p.save(p.field);
        await waitFor(async () => Boolean((await cursor(doc)).requested), '요청으로 접수');
        await sleep(300);
        assert.deepEqual([await same(), await written(), await saved(doc, words)], [true, words, false], '거절된 뒤에도 남는다');
        assert.match(await text('#band'), /커서를 요청했습니다.*쓰던 글은 이 화면에 남아 있습니다/);
        await done(doc);
        await waitFor(async () => !/작업 중/.test(await text('#band')), 'AI 가 돌려줌');
        await sleep(300);
        assert.deepEqual([await same(), await written()], [true, words], '돌려준 뒤에도 남는다');
        await p.save(p.field);
        await waitFor(() => saved(doc, words), '저장됨');
        await shot(`${p.name}-${how}-2-저장한-뒤`);
      });
    }
  }

  const log = PLUGINS[1];
  const reloaded = () => waitFor(async () => (await inFrame('window.__same !== true && document.querySelectorAll("button").length >= 0').catch(() => false)), '다시 올림');
  const opened = async (title) => { await toAi(false); return open(log.id, title); };
  const writing = async () => { await log.start(); await type(log.field, '쓰던 글'); };
  const own = () => inFrame(`${log.field}?.value`);

  await step('[강제로 가져오기] 뒤에도 글이 남고 저장된다', async () => {
    const doc = await opened('강제로');
    await writing();
    await log.more();
    ok(await ops(doc, log.write(1)));
    await click('[data-cursor="take"]');
    await waitFor(() => hostEval(`[...document.querySelectorAll('[aria-modal="true"]:not([hidden]) button')].some((b) => b.textContent === '강제로 가져오기')`), '확인 창');
    await hostEval(`[...document.querySelectorAll('[aria-modal="true"]:not([hidden]) button')].find((b) => b.textContent === '강제로 가져오기').click()`);
    await waitFor(async () => (await cursor(doc)).holder === 'human', '사람이 쥠');
    await sleep(500);
    assert.deepEqual([await same(), await own()], [true, '쓰던 글']);
    await log.save();
    await waitFor(() => saved(doc, '쓰던 글'), '저장됨');
  });

  await step('플러그인 화면에 들어간 적이 없으면 다시 올려 읽기만 하는 화면이 된다', async () => {
    const doc = await opened('들어가지 않음');
    ok(await ops(doc, log.write(1)));
    await reloaded();
    await waitFor(() => inFrame(`!${button('+ 메모')}`), '읽기만');
    assert.doesNotMatch(await text('#band'), /쓰던 글은/);
    await done(doc);
    await waitFor(() => inFrame(`!!${button('+ 메모')}`), '다시 고칠 수 있음');
  });

  await step('[완료] 를 누른 뒤 AI 가 쥐면 다시 올린다', async () => {
    const doc = await opened('완료');
    await take(doc);
    await writing();
    await click('#cursorBtn');
    await waitFor(async () => (await cursor(doc)).holder === null, '돌려줌');
    ok(await ops(doc, log.write(1)));
    await reloaded();
  });

  await step('[허락] 을 누르면 다시 올린다. 그 뒤 다시 들어가 쓰면 남는다', async () => {
    const doc = await opened('허락');
    await take(doc);
    await writing();
    assert.equal((await ops(doc, log.write(1))).reason, 'cursor_with_person');
    await click('[data-cursor="allow"]');
    await reloaded();
    ok(await ops(doc, log.write(1), { done: true }));
    await waitFor(() => inFrame(`!!${button('+ 메모')}`), '다시 고칠 수 있음');
    await sleep(500);
    await mark();
    await writing();
    ok(await ops(doc, log.write(2)));
    await sleep(700);
    assert.deepEqual([await same(), await own()], [true, '쓰던 글']);
  });

  await step('화면에 스크립트 오류가 없다', async () => assert.deepEqual(problems, []));
} catch (e) {
  exitCode = 1;
  console.log(`중단: ${e.stack ?? e.message}`);
} finally {
  console.log(`\n${passed} 통과. 화면 사진: ${shots}`);
  // Windows 에서는 kill 만으로 브라우저가 남는다. 먼저 스스로 끄게 한다
  if (ws) await Promise.race([send('Browser.close').catch(() => undefined), sleep(1500)]);
  browser.kill();
  await core.close().catch(() => undefined);
  await sleep(500);
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    // 브라우저가 파일을 놓기 전이면 임시 폴더는 남는다
  }
  process.exit(exitCode);
}
