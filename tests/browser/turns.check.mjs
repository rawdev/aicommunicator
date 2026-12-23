// 여러 AI 대화의 토론을 시작하고 멈추는 확인 창과 띠(turn-taking.md 6절)를 실제 코어와 브라우저로 본다. npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/turns.check.mjs
// 임시 데이터 폴더와 포트 0 으로 코어를 이 프로세스에 켠다. AI 대화는 흉내(MCP 연결)이고, 깨울 수 있는 상태는 aic watch 가 여는 알림 연결
// (events?chat=)과 가짜 Codex 상태로 만든다. 실제 Claude 와 Codex 는 부르지 않는다. 사람이 하는 일(복사, 시작, 멈추기, 닫기)은 화면의 버튼을 눌러
// 하고, 화면을 새로 고치지 않아도 바뀌는지 본다. 원격 사람(휴대폰)의 화면도 연다. Edge 나 Chrome 이 필요하다. 다른 곳에 있으면 AIC_BROWSER 에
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-turns-check-'));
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
  codexWatch: (thread) => {
    if (!connection.codexWatches?.some((w) => w.thread === thread)) connection.codexWatches = [...(connection.codexWatches ?? []), { thread, status: 'ready', note: '' }];
    return { started: true, already: false, ready: true };
  },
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
const watches = [];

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
const fits = () => hostEval(`document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#turnBand *, #turnDialog *')].every((e) => { const r = e.getBoundingClientRect(); return !r.width || r.right <= innerWidth + 1; })`);
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `turns-${name}.png`), Buffer.from(r.data, 'base64'));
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
/** 그 대화의 aic watch 처럼 알림을 듣는다. 이것이 열려 있는 동안 코어는 그 대화를 깨울 수 있는 것으로 본다. */
async function watch(doc, n) {
  const stop = new AbortController();
  watches.push(stop);
  // 응답을 붙잡아 둔다. 놓으면 메모리를 정리할 때 연결이 닫혀 깨울 수 없는 대화가 된다
  stop.response = await fetch(`${core.url}/api/documents/${doc}/events?chat=${uuid(n)}`, { headers: { authorization: `Bearer ${core.keys.ai}` }, signal: stop.signal });
  return stop;
}
let seq = 0;
const base = async (doc) => (await http(`/api/documents/${doc}/instances`)).latest;
const say = async (who, doc, turn, steps = [{ op: 'log.add', input: { title: '글', decided: '생각을 적었습니다' } }]) => {
  const r = await who('apply_operation', { document: doc, request_id: `c-${(seq += 1)}`, base_revision: await base(doc), steps, ...(turn ? { turn } : {}) });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
};
const turns = async (doc) => (await http(`/api/documents/${doc}/turns`)).turns;
const copiedLine = () => hostEval('window.__copied');
const asOf = (line) => /as:"([^"]+)"/.exec(line)[1];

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
  // 복사한 글을 시험이 읽는다. 화면이 부르는 것은 그대로 navigator.clipboard.writeText 다. now 는 흐른 시간을 앞당길 때 쓴다
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (x) => { window.__copied = x; } } }); const real = Date.now; window.__ahead = 0; Date.now = () => real() + window.__ahead;` });
  await size(WIDE);
  await scheme('light');

  const control = await chat('claude-code', { 'x-aic-chat': uuid(1) });
  const opened = await control('create_document', { title: '모바일 앱 검토', plugin: 'aic.process-log' });
  const doc = (await http(`/api/starts/${encodeURIComponent(opened.start)}/choose`, { title: opened.title })).start.document;
  const open = async (key, language = 'ko') => {
    await http('/api/settings/language', { language });
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${core.url}/#key=${key}` });
    await waitFor(() => hostEval(`document.getElementById('workTitle')?.textContent === '모바일 앱 검토' && !document.getElementById('view').hidden`), '작업이 열림', 20000);
    await sleep(700);
  };
  await open(core.keys.human);
  const review = await chat('claude-code', { 'x-aic-chat': uuid(2) });
  const security = await chat('codex-mcp-client', { 'x-aic-codex-thread': uuid(3) });

  await step('AI 가 토론을 요청하면 확인 창이 스스로 열린다. 초점은 제목이고 [시작] 은 눌리지 않으며 주제는 글자로만 보인다', async () => {
    assert.equal(await text('#turnBand'), '');
    await say(control, doc, { do: 'ask', topic: '<b>모바일 앱</b>을 먼저 만들지, 웹 화면을 다듬을지 정한다', members: ['검토', '보안'], rounds: 3 });
    await waitFor(() => text('#turnDialog'), '확인 창');
    assert.equal(await hostEval('document.activeElement.id'), 'turnTitle');
    assert.equal(await hostEval(`document.querySelector('[data-turn="start"]').disabled`), true);
    assert.match(await text('#turnDialog'), /<b>모바일 앱<\/b>을 먼저/);
    assert.equal(await text('[data-turn="why"]'), '아직 시작할 수 없습니다. 들어오지 않은 AI: 검토, 보안');
    await shot('01-요청');
  });

  await step('[복사] 한 줄을 대화에 넣으면 새로 고치지 않아도 상태가 바뀌고, 고른 횟수와 초점이 남는다', async () => {
    await click('[data-turn-copy="검토"]');
    await waitFor(copiedLine, '복사');
    assert.match(await text('#turnCopied'), /"검토" 역할을 맡길 대화창/);
    await hostEval(`(() => { const s = document.querySelector('[data-turn="rounds"]'); s.focus(); s.value = '2'; s.dispatchEvent(new Event('change')); })()`);
    await say(review, doc, { do: 'join', as: asOf(await copiedLine()) }, []);
    await waitFor(async () => (await hostEval(`document.querySelector('[data-turn-row="검토"]').dataset.state`)) === 'stuck', '검토가 들어옴');
    assert.match(await text('[data-turn-row="검토"]'), /검토\(Claude Code\).*들어왔지만 깨울 수 없음.*aic watch 를 켜 줘/);
    assert.deepEqual(await hostEval(`[document.querySelector('[data-turn="rounds"]').value, document.activeElement.dataset.turn]`), ['2', 'rounds']);
    await shot('02-깨울-수-없음');
    await scheme('dark');
    await shot('02-깨울-수-없음-어두운-화면');
    await size(NARROW);
    await sleep(200);
    assert.equal(await fits(), true, '좁은 창에서 옆으로 넘치지 않는다');
    await shot('02-깨울-수-없음-좁은-창');
    await size(WIDE);
    await scheme('light');
  });

  await step('Esc 로 닫으면 요청은 띠에 남고 [열기] 로 다시 연다', async () => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await waitFor(async () => (await text('#turnDialog')) === '', '창이 닫힘');
    assert.match(await text('#turnBand'), /준비된 AI 0\/2/);
    await shot('03-요청-띠');
    await click('[data-turn="open"]');
    await waitFor(() => text('#turnDialog'), '창이 열림');
  });

  let reviewWatch;
  await step('[복사] 를 누르고 있는 동안 다른 AI 의 상태가 바뀌어도 손을 떼면 복사된다', async () => {
    await hostEval(`navigator.clipboard.writeText('')`);
    const p = await hostEval(`(() => { const b = document.querySelector('[data-turn-copy="보안"]'); b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const mouse = (type) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await mouse('mousePressed');
    reviewWatch = await watch(doc, 2);
    await waitFor(async () => (await turns(doc)).members[0].wakeable, '코어에서 검토를 깨울 수 있음');
    await sleep(800);
    assert.equal(await hostEval(`document.querySelector('[data-turn-row="검토"]').dataset.state`), 'stuck', '누르는 동안에는 그대로다');
    await mouse('mouseReleased');
    await waitFor(async () => (await copiedLine())?.includes('보안-'), '복사');
    await waitFor(async () => (await hostEval(`document.querySelector('[data-turn-row="검토"]').dataset.state`)) === 'ready', '손을 뗀 뒤 그림');
  });

  await step('Codex 대화가 들어오고 모두 깨울 수 있으면 [시작] 이 눌린다', async () => {
    await click('[data-turn-copy="보안"]');
    await waitFor(async () => (await copiedLine()).includes('보안-'), '복사');
    await say(security, doc, { do: 'join', as: asOf(await copiedLine()) }, []);
    await watch(doc, 1);
    await waitFor(() => hostEval(`!document.querySelector('[data-turn="start"]').disabled`), '모두 준비됨');
    assert.equal(await text('[data-turn="why"]'), '');
    await shot('04-준비됨');
    await click('[data-turn="start"]');
    await waitFor(async () => (await text('#turnDialog')) === '', '시작');
    assert.equal(await text('#turnBand'), 'AI 토론 1/2회 답을 기다리는 AI: 검토(Claude Code), 보안(Codex) 멈추기');
    assert.equal((await turns(doc)).rounds, 2);
    await shot('05-도는-띠');
  });

  await step('답할 때마다 띠가 바뀌고, 진행 대화의 글과 다음 회가 이어진다', async () => {
    await say(review, doc, { do: 'answer' });
    await waitFor(async () => /기다리는 AI: 보안\(Codex\) 멈추기/.test(await text('#turnBand')), '하나만 남음');
    await say(security, doc, { do: 'answer' });
    await waitFor(async () => /토론을 요청한 대화가 다음 차례를 정하는 중/.test(await text('#turnBand')), '진행 대화의 차례');
    await say(control, doc, { do: 'give', to: ['검토', '보안'] });
    await waitFor(async () => /^AI 토론 2\/2회/.test(await text('#turnBand')), '2회');
  });

  await step('조용한 대화와 사람의 커서를 기다리는 대화를 이름과 함께 알린다', async () => {
    await http(`/api/documents/${doc}/cursor`, { action: 'edit' });
    const refused = await security('apply_operation', { document: doc, request_id: 'held', base_revision: await base(doc), steps: [{ op: 'log.add', input: { title: '글', decided: '생각' } }], turn: { do: 'answer' } });
    assert.equal(refused.reason, 'cursor_with_person', JSON.stringify(refused));
    await hostEval('window.__ahead = 3 * 60 * 1000; refreshTurns()');
    await waitFor(async () => /검토\(Claude Code\) 의 대화창을 보세요\. 3분째/.test(await text('#turnBand')), '조용함');
    assert.match(await text('#turnBand'), /보안\(Codex\) 의 글을 저장하지 못했습니다/);
    await shot('06-할-일이-있는-띠');
    await scheme('dark');
    await shot('06-할-일이-있는-띠-어두운-화면');
    await size(NARROW);
    await sleep(200);
    assert.equal(await fits(), true);
    await shot('06-할-일이-있는-띠-좁은-창');
    await size(WIDE);
    await scheme('light');
    await hostEval('window.__ahead = 0; refreshTurns()');
    await http(`/api/documents/${doc}/cursor`, { action: 'done' });
    await waitFor(async () => !/저장하지 못/.test(await text('#turnBand')), '커서가 풀림');
  });

  await step('모두 합의하고 끝나면 까닭이 남고 [닫기] 는 새로 고쳐도 숨어 있다', async () => {
    await say(review, doc, { do: 'answer', agree: true });
    reviewWatch.abort();
    await waitFor(async () => /깨울 수 없는 AI: 검토\(Claude Code\)/.test(await text('#turnBand')), 'watch 가 꺼짐');
    await say(security, doc, { do: 'answer', agree: true });
    await say(control, doc, { do: 'finish' });
    await waitFor(async () => /모두 합의하고 끝났습니다/.test(await text('#turnBand')), '끝');
    await shot('07-끝');
    await click('[data-turn="close"]');
    await waitFor(async () => (await text('#turnBand')) === '', '닫힘');
    await open(core.keys.human);
    assert.equal(await text('#turnBand'), '');
  });

  await step('영어 화면', async () => {
    await open(core.keys.human, 'en');
    await say(control, doc, { do: 'ask', topic: 'Mobile app first, or polish the web screen?', members: ['Review', 'Security'] }, []);
    await waitFor(() => text('#turnDialog'), '확인 창');
    await click('[data-turn-row="Review"] summary');
    await say(review, doc, { do: 'join', as: asOf((await turns(doc)).members[0].pasteLine) }, []);
    await waitFor(() => text('[data-turn-row="Review"] .help'), '들어옴');
    assert.equal(await hostEval(`document.querySelector('[data-turn-row="Review"] details').open`), true, '펼친 글은 다시 그려도 펼쳐 있다');
    assert.doesNotMatch((await text('#turnDialog')) + (await text('#turnBand')), /[가-힣]/);
    await shot('08-영어');
    await scheme('dark');
    await size(NARROW);
    await sleep(200);
    assert.equal(await fits(), true);
    await shot('08-영어-어두운-좁은-창');
    await size(WIDE);
    await scheme('light');
  });

  await step('원격 사람(휴대폰)의 화면에는 확인 창이 없고 띠와 [멈추기] 만 있다', async () => {
    const phone = await http('/api/participants', { kind: 'human', name: '휴대폰' });
    assert.equal((await http(`/api/documents/${doc}/participants`, { participant: phone.participant.id, allowed: true })).ok, true);
    await size(NARROW);
    await open(phone.key);
    assert.equal(await text('#turnDialog'), '');
    await say(security, doc, { do: 'join', as: asOf((await turns(doc)).members[1].pasteLine) }, []);
    await watch(doc, 2);
    await waitFor(async () => (await turns(doc)).startable, '모두 준비됨');
    const v = await turns(doc);
    assert.equal((await http(`/api/documents/${doc}/turns`, { action: 'start', id: v.id, seen: v.seen })).turns.state, 'running');
    await waitFor(async () => /^AI 토론 1\/5회 답을 기다리는 AI: Review, Security 멈추기$/.test(await text('#turnBand')), '띠');
    assert.equal(await text('#turnDialog'), '');
    assert.equal(await fits(), true);
    await shot('09-휴대폰');
    await click('[data-turn="stop"]');
    await waitFor(async () => (await turns(doc)).reason === 'stopped', '멈춤');
    await waitFor(async () => /멈췄습니다\. 더 깨우지 않습니다.*닫기$/.test(await text('#turnBand')), '결과');
    await shot('10-휴대폰-멈춤');
    await size(WIDE);
    await open(core.keys.human);
    assert.match(await text('#turnBand'), /멈췄습니다\. 더 깨우지 않습니다/);
    await shot('11-멈춘-띠');
  });

  await step('화면에 스크립트 오류가 없다', async () => assert.deepEqual(problems, []));
} catch (e) {
  exitCode = 1;
  console.log(`중단: ${e.stack ?? e.message}`);
} finally {
  console.log(`\n${passed} 통과. 화면 사진: ${shots}`);
  for (const w of watches) w.abort();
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
