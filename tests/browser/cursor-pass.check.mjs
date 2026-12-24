// 사람이 쥔 커서를 AI 가 쓰려 할 때 바로 넘기는 설정(cursor.md 6절 8번)을 실제 코어와 브라우저로 본다. npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/cursor-pass.check.mjs
// 임시 데이터 폴더와 포트 0 으로 코어를 이 프로세스에 켠다. AI 대화는 흉내(MCP 연결)다. 전체 설정에서 켜고 끄는 것, 커서를 쥐고 있다는 줄의 글,
// 다른 창과 원격 사람의 화면이 다시 열리지 않고 따라오는 것, 넘어간 뒤의 화면을 본다. Edge 나 Chrome 이 필요하다. 다른 곳에 있으면 AIC_BROWSER 에
// 경로를 적는다. 화면 사진은 AIC_SHOTS 폴더에 남긴다.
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-cursor-pass-check-'));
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

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const i = ++id;
    waiting.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id: i, method, params }));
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
async function hostEval(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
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
const fits = () => hostEval(`document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#settingsBody *, #cursorNote')].every((e) => { const r = e.getBoundingClientRect(); return !r.width || r.right <= innerWidth + 1; })`);
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `cursor-pass-${name}.png`), Buffer.from(r.data, 'base64'));
}
const WIDE = { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false };
const NARROW = { width: 375, height: 812, deviceScaleFactor: 2, mobile: true };
const size = (s) => send('Emulation.setDeviceMetricsOverride', s);
const scheme = (value) => send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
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
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await size(WIDE);
  await scheme('light');

  const ai = await chat('claude-code', { 'x-aic-chat': uuid(1) });
  const started = await ai('create_document', { title: '커서 확인', plugin: 'aic.process-log' });
  const doc = (await http(`/api/starts/${encodeURIComponent(started.start)}/choose`, { title: started.title })).start.document;
  const write = async () => ai('apply_operation', { document: doc, request_id: `c-${(seq += 1)}`, base_revision: await base(doc), steps: [{ op: 'log.add', input: { title: '글', decided: '생각을 적었습니다' } }] });
  const open = async (key, language = 'ko') => {
    await http('/api/settings/language', { language });
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${core.url}/#key=${key}` });
    await waitFor(() => hostEval(`document.getElementById('workTitle')?.textContent === '커서 확인' && !document.getElementById('view').hidden`), '작업이 열림', 20000);
    await sleep(700);
    // 화면이 다시 열리면 이 표시가 없어진다
    await hostEval('window.__same = true');
  };
  const box = '[data-cursor-setting] input';
  const settingsOpen = async () => {
    await hostEval('openSettings()');
    await waitFor(() => hostEval(`Boolean(document.querySelector('#settingsBody > div'))`), '전체 설정');
  };
  const holder = async () => (await http(`/api/documents/${doc}/instances`)).cursor.holder;
  await open(core.keys.human);

  assert.equal((await http('/api/settings')).cursorToAi, true, '처음에는 켜져 있다');
  await http('/api/settings/cursor', { toAi: false });
  await step('전체 설정의 언어 아래에 줄이 있고, 꺼 두면 꺼져 있다. 켜면 저장되고 초점이 남는다', async () => {
    await click('#cursorBtn');
    await waitFor(async () => /저절로 AI 에게 넘어가지 않습니다/.test(await text('#cursorNote')), '꺼진 때의 글');
    await shot('01-꺼짐-안내');
    await settingsOpen();
    assert.equal(await hostEval(`document.querySelector('[data-language-setting]').nextElementSibling === document.querySelector('[data-cursor-setting]')`), true);
    assert.equal(await hostEval(`document.querySelector('${box}').checked`), false);
    await shot('02-설정-꺼짐');
    await click(box);
    await waitFor(async () => (await http('/api/settings')).cursorToAi, '켜짐');
    await sleep(300);
    assert.deepEqual(await hostEval(`[document.querySelector('${box}').checked, document.activeElement === document.querySelector('${box}'), window.__same]`), [true, true, true]);
    await shot('03-설정-켜짐');
    await scheme('dark');
    await size(NARROW);
    await sleep(200);
    assert.equal(await fits(), true, '좁은 창에서 옆으로 넘치지 않는다');
    await shot('03-설정-켜짐-어두운-좁은-창');
    await size(WIDE);
    await scheme('light');
    await hostEval('closeSettings()');
  });

  await step('커서를 쥔 줄이 사실에 맞는 글로 바뀌고, 다른 창에서 끄고 켜도 화면이 다시 열리지 않는다', async () => {
    assert.equal(await text('#cursorNote'), '지금 이 작업의 커서를 쥐고 있습니다. AI 가 고치려고 하면 커서가 바로 AI 로 넘어갑니다. 다 고쳤으면 [완료] 를 누르세요. 바로 넘어가지 않게 하려면 설정의 "커서" 에서 끄세요.');
    await shot('04-켜짐-안내');
    await http('/api/settings/cursor', { toAi: false });
    await waitFor(async () => /저절로 AI 에게 넘어가지 않습니다/.test(await text('#cursorNote')), '꺼짐');
    await http('/api/settings/cursor', { toAi: true });
    await waitFor(async () => /바로 AI 로 넘어갑니다/.test(await text('#cursorNote')), '켜짐');
    assert.equal(await hostEval('window.__same'), true);
  });

  await step('AI 가 고치면 한 번에 저장되고 화면은 AI 가 쥔 때와 같다', async () => {
    const r = await write();
    assert.equal(r.ok, true, JSON.stringify(r));
    await waitFor(async () => /작업 중/.test(await text('#band')), 'AI 작업 중 띠');
    assert.equal(await text('#cursorNote'), '');
    await sleep(500);
    await shot('05-넘어간-뒤');
  });

  await step('저장하지 못하면 체크 상자를 되돌린다', async () => {
    await settingsOpen();
    await hostEval(`(() => { const real = api; window.__api = real; api = async (p, o) => { if (p === '/api/settings/cursor') throw new Error('저장 실패'); return real(p, o); }; })()`);
    await click(box);
    await waitFor(async () => (await text('#status')) === '저장 실패', '실패를 알림');
    assert.equal(await hostEval(`document.querySelector('${box}').checked`), true);
    await hostEval(`api = window.__api; closeSettings()`);
  });

  await step('영어 화면', async () => {
    await ai('read_changes', { document: doc, done: true });
    await open(core.keys.human, 'en');
    await click('#cursorBtn');
    await waitFor(async () => /passes to an AI as soon as/.test(await text('#cursorNote')), '영어 글');
    await settingsOpen();
    assert.doesNotMatch(await text('[data-cursor-setting]'), /[가-힣]/);
    await shot('06-영어');
    await hostEval('closeSettings()');
  });

  await step('원격 사람의 화면에는 설정 줄이 없고, 커서를 쥔 줄은 사실과 맞다', async () => {
    await http(`/api/documents/${doc}/cursor`, { action: 'done' });
    const phone = await http('/api/participants', { kind: 'human', name: '휴대폰' });
    assert.equal((await http(`/api/documents/${doc}/participants`, { participant: phone.participant.id, allowed: true })).ok, true);
    await size(NARROW);
    await open(phone.key);
    await settingsOpen();
    assert.equal(await hostEval(`document.querySelector('[data-cursor-setting]')`), null);
    await hostEval('closeSettings()');
    await click('#cursorBtn');
    await waitFor(async () => /바로 AI 로 넘어갑니다/.test(await text('#cursorNote')), '휴대폰의 글');
    await shot('07-휴대폰');
    assert.equal((await write()).ok, true);
    assert.equal(await holder(), 'ai');
    await size(WIDE);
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
