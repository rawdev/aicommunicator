// 토론의 백그라운드 참가자를 고르고 시작하고 다시 하는 확인 창과 띠를 실제 코어와 브라우저로 본다. npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/turns-background.check.mjs
// 임시 데이터 폴더와 포트 0 으로 코어를 이 프로세스에 켠다. 실제 claude 와 codex 는 부르지 않는다. 가짜로 켜는 쪽(runner)이 코어가 준 표로 MCP 에 붙어 답하고, 언제 답하거나
// 실패하는지는 단계마다 정한다. 사람이 하는 일은 화면에서 누른다. Edge 나 Chrome 이 필요하다(AIC_BROWSER). 화면 사진은 AIC_SHOTS 폴더에 남긴다.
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-turns-background-check-'));
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(shots, { recursive: true });
const project = path.join(fs.realpathSync.native(tmp), '아주-긴-프로젝트-폴더-이름-that-has-no-space-'.repeat(2), 'shop');
fs.mkdirSync(project, { recursive: true });

/** 코어가 켠 실행. 끝은 단계가 정한다. */
const runs = [];
const claude = { engine: 'claude', app: 'Claude Code', ready: true, why: null, pays: 'plan', account: 'hash-1', readsFiles: true, models: [['fable', 'Fable'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']].map(([id, name]) => ({ id, name, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] })) };
const codex = { engine: 'codex', app: 'Codex', ready: true, why: null, pays: 'plan', account: 'hash-2', readsFiles: true, models: [{ id: 'gpt-6-sol', name: 'GPT-6-Sol', efforts: ['low', 'medium', 'high', 'xhigh', 'ultra'], isDefault: true }, { id: 'gpt-5.6-luna-long-model-name', name: 'GPT-5.6-Luna with a rather long model name', efforts: ['low', 'medium'] }] };
let slow = 0; // 로그인을 보는 데 걸리는 시간
const runner = {
  status: async (engine) => {
    await sleep(slow);
    return { ...(engine === 'claude' ? claude : codex) };
  },
  start: (start, onEnd) => {
    const run = { ...start, ended: false, end: (e = { cause: null, note: '' }) => { if (!run.ended) { run.ended = true; onEnd(e); } } };
    runs.push(run);
  },
  stop: (id) => runs.find((r) => r.id === id)?.end(),
  stopAll: async () => runs.forEach((r) => r.end()),
};
const core = await startCore({ port: 0, data: path.join(tmp, 'data'), language: 'ko', pluginDirs: [path.join(root, 'packages')], watchCommand: 'aic-test watch', aiConnection: newAiConnection(), openScreen: () => true, background: runner, log: () => {}, error: () => {} });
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
const fits = () => hostEval(`document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#turnBand *, #turnDialog *, #talkDialog *')].every((e) => { const r = e.getBoundingClientRect(); return !r.width || r.right <= innerWidth + 1; })`);
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `turns-background-${name}.png`), Buffer.from(r.data, 'base64'));
}
const WIDE = { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false };
const NARROW = { width: 390, height: 812, deviceScaleFactor: 2, mobile: true };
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

/** 넓은 창과 휴대폰의 폭, 밝은 화면과 어두운 화면에서 찍는다. 어디에서도 옆으로 넘치지 않는다. at 이 있으면 그것이 보이게 내린다. */
async function looks(name, at = null) {
  for (const [where, s] of [['넓은', WIDE], ['좁은', NARROW]]) {
    await size(s);
    for (const theme of ['light', 'dark']) {
      await scheme(theme);
      if (at) await hostEval(`document.querySelector(${JSON.stringify(at)}).scrollIntoView({ block: 'center' })`);
      await sleep(150);
      assert.equal(await fits(), true, `${name} ${where} 창에서 넘친다`);
      await shot(`${name}-${where}-${theme}`);
    }
  }
  await size(WIDE);
  await scheme('light');
  // 창이 넓은 폭으로 다시 놓이기 전에 버튼을 찾으면 다른 곳을 누른다
  await sleep(150);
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
/** 고르는 칸에서 값을 고른다. */
const choose = (selector, value) => hostEval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.focus(); e.value = ${JSON.stringify(value)}; if (e.value !== ${JSON.stringify(value)}) throw new Error('고를 것이 없다'); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const valueOf = (selector) => hostEval(`document.querySelector(${JSON.stringify(selector)})?.value`);
const optionOf = (role) => hostEval(`(() => { const o = [...document.querySelector('[data-turn-assign="${role}"]').options].find((x) => x.value === 'background:claude'); return [o.textContent, o.disabled]; })()`);
const enabled = (name) => waitFor(() => hostEval(`document.querySelector('[data-turn="${name}"]')?.disabled === false`), `${name} 을 누를 수 있음`);
let seq = 0;
const base = async (doc) => (await http(`/api/documents/${doc}/instances`)).latest;
const TEXT = [{ op: 'log.add', input: { title: '글', decided: '생각을 적었습니다' } }];
const say = async (who, doc, turn, more = {}) => {
  const r = await who('apply_operation', { document: doc, request_id: `c-${(seq += 1)}`, base_revision: await base(doc), steps: TEXT, turn, ...more });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
};
const turns = async (doc) => (await http(`/api/documents/${doc}/turns`)).turns;
/** 백그라운드의 AI 처럼 표로 붙어 답 하나를 저장하고 끝난다. */
const answer = async (run, doc) => {
  const ai = await chat(run.engine === 'codex' ? 'codex-mcp-client' : 'claude-code', { authorization: `Bearer ${run.ticket}` });
  await ai('read_changes', {});
  await say(ai, doc, { do: 'answer' });
  run.end();
};
const running = () => runs.filter((r) => !r.ended);
const band = (re, what) => waitFor(async () => re.test(await text('#turnBand')), what);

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

  const control = await chat('claude-code', { 'x-aic-chat': uuid(1) });
  const opened = await control('create_document', { title: '모바일 앱 검토', plugin: 'aic.process-log' });
  const doc = (await http(`/api/starts/${encodeURIComponent(opened.start)}/choose`, { title: opened.title })).start.document;
  await watch(doc, 1);
  const open = async (key, language = 'ko') => {
    await http('/api/settings/language', { language });
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${core.url}/#key=${key}` });
    await waitFor(() => hostEval(`document.getElementById('workTitle')?.textContent === '모바일 앱 검토' && !document.getElementById('view').hidden`), '작업이 열림', 20000);
    await sleep(700);
  };
  await open(core.keys.human);
  const ask = (more = {}) => say(control, doc, { do: 'ask', topic: '모바일 앱을 먼저 만들지 정한다', after: 'new', words: ['처음 말씀'], members: ['검토', '보안'], rounds: 3, ...more });

  await step('로그인하지 않았으면 까닭과 함께 고를 수 없고, 로그인하면 열린 대화가 없어도 고를 수 있다', async () => {
    Object.assign(claude, { ready: false, why: 'signed_out' });
    await ask();
    await waitFor(() => hostEval(`document.querySelector('[data-turn-assign="검토"]')?.options.length > 1`), '고르는 칸');
    // 처음에는 확인하는 중이다. 목록은 그것을 기다리지 않는다
    await waitFor(async () => (await optionOf('검토'))[0] === '백그라운드 Claude Code, 로그인되어 있지 않음', '까닭');
    assert.equal((await optionOf('검토'))[1], true);
    assert.equal(await hostEval(`document.querySelector('[data-turn-assign="검토"]').disabled`), false, '펴서 까닭을 볼 수 있다');
    await looks('01-고를-수-없음');
    Object.assign(claude, { ready: true, why: null });
    await waitFor(async () => (await optionOf('검토'))[1] === false, '고를 수 있음');
    assert.equal(await text('[data-turn-part="background"]'), '');
    await choose('[data-turn-assign="검토"]', 'background:claude');
    await waitFor(() => text('[data-turn-part="background"]'), '백그라운드 칸');
    assert.match(await text('[data-turn-row="검토"]'), /^검토 백그라운드 Claude Code 준비됨 빼기 고치기 모델 기본값 /);
    await choose('[data-turn-assign="보안"]', 'background:claude');
    await waitFor(async () => /최대 6번 실행/.test(await text('[data-turn="background-runs"]')), '둘의 횟수');
    await looks('02-고름');
  });

  await step('로그인이 풀리면 [시작] 을 누를 수 없고, 창을 연 채로 다시 로그인하면 누를 수 있다', async () => {
    Object.assign(claude, { ready: false, why: 'signed_out' });
    await waitFor(async () => /로그인되어 있지 않습니다/.test(await text('[data-turn-row="검토"]')), '줄의 까닭');
    assert.equal(await hostEval(`document.querySelector('[data-turn="start"]').disabled`), true);
    Object.assign(claude, { ready: true, why: null });
    await enabled('start');
    assert.match(await text('[data-turn-row="검토"]'), /준비됨/);
  });

  await step('폴더를 치는 동안 목록을 다시 읽어도 글과 초점이 남는다. 쓸 수 없는 폴더는 까닭을 보이고, 맞는 폴더로 시작한다', async () => {
    assert.match(await text('[data-permission-warning="검토"]'), /권한 문제로 이 역할의 작업이 멈출 수 있습니다/);
    await click('[data-permission-search="검토"]');
    assert.match(await text('[data-permissions="검토"]'), /링크를 직접 열려면/);
    assert.equal(await hostEval(`document.querySelector('[data-permission-search="보안"]').checked`), false);
    await click('[data-permission-read="검토"]');
    await click('[data-permission-folder="검토"]');
    await send('Input.insertText', { text: 'C:/없는-폴더' });
    await sleep(2500);
    assert.deepEqual(await hostEval('[document.activeElement.dataset.permissionFolder, document.activeElement.value]'), ['검토', 'C:/없는-폴더']);
    assert.equal(await hostEval(`document.querySelector('[data-turn="start"]').disabled`), true);
    await click('[data-permission-check="검토"]');
    await waitFor(async () => /폴더를 확인할 수 없습니다/.test(await text('[data-permission-result="검토"]')), '거절');
    await looks('03-쓸-수-없는-폴더');
    await hostEval(`(() => { const e = document.querySelector('[data-permission-folder="검토"]'); e.focus(); e.select(); })()`);
    await send('Input.insertText', { text: project });
    await click('[data-permission-check="검토"]');
    await waitFor(async () => (await text('[data-permission-result="검토"]')).includes(project), '실제 경로');
    await looks('04-긴-폴더', '[data-permission-result="검토"]');
    for (const s of [NARROW, WIDE]) {
      await size(s);
      await sleep(200);
      assert.equal(await hostEval(`(() => { const e = document.querySelector('[data-permission-result="검토"]'); return e.scrollWidth <= e.clientWidth + 1; })()`), true, '긴 폴더가 모두 보인다');
    }
    await enabled('start');
    await click('[data-turn="start"]');
    await waitFor(async () => (await text('#turnDialog')) === '', '시작');
    await waitFor(() => running().length === 2, '둘을 켬');
    assert.deepEqual(runs.map((r) => [r.folder, r.policy.webSearch, r.policy.webFetch]), [[project, true, false], [null, false, false]]);
  });

  await step('답하는 시간이 흐르고, 흐르는 동안 버튼의 초점이 남는다', async () => {
    await band(/검토 역할이 백그라운드에서 답하는 중 \(Claude Code, \d+초\) 보안 역할이/, '답하는 중');
    assert.doesNotMatch(await text('#turnBand'), /답을 기다리는 AI/);
    await hostEval(`document.querySelector('[data-turn="stop"]').focus()`);
    const before = await text('[data-turn-running="검토"]');
    await waitFor(async () => (await text('[data-turn-running="검토"]')) !== before, '시간이 흐름');
    assert.equal(await hostEval('document.activeElement.dataset.turn'), 'stop');
    await looks('05-답하는-중');
  });

  await step('한도에 닿으면 까닭과 [다시 하기] 가 나오고, 누르면 다시 켜져 토론이 이어진다', async () => {
    const [review, security] = runs;
    review.end({ cause: 'limit', note: `You've hit your limit <b>x</b> ${'very-long-error-without-space-'.repeat(6)}` });
    await band(/사용 한도를 모두 썼습니다.*<b>x<\/b>.*다시 하기/, '실패');
    assert.match(await text('#turnBand'), /보안 역할이 백그라운드에서 답하는 중/);
    await looks('06-멈춤');
    await click('[data-turn-retry="검토"]');
    await waitFor(() => running().length === 2, '다시 켬');
    await band(/검토 역할이 백그라운드에서 답하는 중/, '다시 답하는 중');
    assert.equal(await text('[data-turn-failed="검토"]'), '');
    await answer(security, doc);
    await answer(running()[0], doc);
    await band(/진행하는 대화가 다음 차례를 정하는 중.*지금까지 백그라운드 AI 를 3번 실행했습니다/, '진행 대화의 차례');
    await shot('07-진행-대화의-차례');
  });

  await step('사람의 커서를 기다리면 켜지 않고 그렇다고 적는다', async () => {
    await http('/api/settings/cursor', { toAi: false });
    await say(control, doc, { do: 'give', to: ['검토'] });
    await waitFor(() => running().length === 1, '켬');
    const run = running()[0];
    const ai = await chat('claude-code', { authorization: `Bearer ${run.ticket}` });
    await ai('read_changes', {});
    const taken = await http(`/api/documents/${doc}/cursor`, { action: 'edit' });
    assert.equal(taken.ok, true, JSON.stringify(taken));
    const no = await ai('apply_operation', { request_id: 'bg-cursor', base_revision: await base(doc), steps: TEXT, turn: { do: 'answer' } });
    assert.equal(no.ok, false, JSON.stringify(no));
    await band(/검토\(백그라운드 Claude Code\) 의 글이 커서를 기다립니다/, '커서를 기다림');
    assert.doesNotMatch(await text('#turnBand'), /답하는 중/);
    await looks('08-커서를-기다림');
  });

  await step('커서를 기다리다 한도에 닿으면 커서의 글 대신 까닭과 [다시 하기] 가 나온다. 로그인이 API 요금으로 바뀌었으면 한 번 알린 뒤에 다시 한다', async () => {
    running()[0].end({ cause: 'limit', note: '' });
    await band(/사용 한도를 모두 썼습니다.*다시 하기/, '실패');
    assert.doesNotMatch(await text('#turnBand'), /저절로 넘기고/);
    claude.pays = 'key';
    const before = runs.length;
    await click('[data-turn-retry="검토"]');
    await band(/지금 로그인은 답할 때마다 API 요금이 청구됩니다/, '요금');
    assert.equal(runs.length, before);
    await looks('08b-요금이-바뀜');
    await click('[data-turn-retry="검토"]');
    await band(/의 글이 커서를 기다립니다/, '다시 커서를 기다림');
    claude.pays = 'plan';
  });

  await step('원격 사람(휴대폰)에게는 상태만 있고 [다시 하기] 가 없다', async () => {
    const phone = await http('/api/participants', { kind: 'human', name: '휴대폰' });
    assert.equal((await http(`/api/documents/${doc}/participants`, { participant: phone.participant.id, allowed: true })).ok, true);
    await size(NARROW);
    await open(phone.key);
    await band(/검토 역할의 백그라운드 AI 가 커서를 기다립니다\./, '상태');
    assert.equal(await hostEval(`document.querySelectorAll('[data-turn-retry]').length`), 0);
    await shot('09-휴대폰');
    const given = await http(`/api/documents/${doc}/turns`, undefined, phone.key);
    assert.doesNotMatch(JSON.stringify(given), /folder|note|pays|shop/);
    await size(WIDE);
  });

  await step('멈추면 백그라운드 AI 도 끈다', async () => {
    await open(core.keys.human);
    await click('[data-turn="stop"]');
    await band(/멈췄습니다\. 더 깨우지 않고 백그라운드 AI 도 껐습니다/, '멈춤');
    await waitFor(() => running().length === 0, '모두 꺼짐');
    await looks('10-멈춘-뒤');
  });

  await step('실패해 멈춘 백그라운드 AI 를 건너뛰고 빼며, 15분 넘게 답하는 AI 에도 버튼이 있다', async () => {
    await http('/api/settings/cursor', { toAi: true });
    const from = runs.length;
    await ask({ topic: '무엇을 먼저 만들지 정한다', chats: [{ name: '검토', background: 'Claude Code' }, { name: '보안', background: 'Claude Code' }] });
    await enabled('start');
    await click('[data-turn="start"]');
    await waitFor(() => running().length === 2, '둘을 켬');
    await band(/보안 역할이 백그라운드에서 답하는 중/, '답하는 중');
    const count = () => hostEval(`['retry', 'skip', 'out'].map((b) => document.querySelectorAll('#turnBand [data-turn-' + b + ']').length)`);
    // 15분을 기다릴 수 없어, 코어가 준 상태를 화면에서만 바꿔 그린다
    await hostEval(`(() => { const v = structuredClone(turnsNow); Object.assign(v.members[1].background, { since: Date.now() - 16 * 60_000 }); turnsNow = v; renderTurnBand(); })()`);
    assert.match(await text('#turnBand'), /보안 역할의 백그라운드 AI 가 16분째 답하는 중입니다\. .*30분 동안 조용하면 .*그대로 두어도 됩니다/);
    assert.deepEqual(await count(), [0, 1, 1]);
    await looks('10b-오래-답하는-중');
    await hostEval('refreshTurns()');
    await waitFor(async () => (await count()).join() === '0,0,0', '코어의 상태');
    runs[from].end({ cause: 'limit', note: '' });
    await band(/사용 한도를 모두 썼습니다.*그대로 두면 멈춘 지 30분 뒤에 AIC 가 빼고 이어 갑니다/, '실패');
    assert.deepEqual(await count(), [1, 1, 1]);
    await looks('10c-멈춘-AI-의-버튼');
    const failed = (await turns(doc)).members.find((m) => m.background.state === 'failed').name;
    await click(`[data-turn-skip="${failed}"]`);
    await band(/이번 차례는 건너뛰었습니다\./, '건너뜀');
    assert.doesNotMatch(await text('#turnBand'), /이번 차례를 건너뛴 AI|하던 일을 마치면/, '멈춘 AI 가 일하고 있다고 하지 않는다');
    assert.equal((await turns(doc)).members.find((m) => m.name === failed).skipped, true);
    assert.deepEqual(await count(), [1, 0, 1], '건너뛴 뒤에도 다시 하거나 뺄 수 있다');
    assert.doesNotMatch(await text('#turnBand'), /30분/, '건너뛴 차례는 시간을 재지 않는다');
    await click(`[data-turn-out="${failed}"]`);
    await band(/화면에서 뺀 AI: /, '뺌');
    assert.deepEqual([(await turns(doc)).members.find((m) => m.name === failed).out, await count()], ['person', [0, 0, 0]]);
    // 늦게 그려진 띠에서 이미 빠진 참가자를 또 눌러도 한국어로 답한다
    await hostEval(`turnAction('drop', { member: '${failed}' })`);
    await waitFor(async () => /그 AI 는 이미 토론에서 빠졌습니다/.test(await hostEval('document.body.innerText')), '이미 빠짐');
    await click('[data-turn="stop"]');
    await waitFor(() => running().length === 0, '모두 꺼짐');
  });

  await step('Codex 와 Claude Code 를 함께 넣는다. 모델과 강도를 고르면 코어에 저장되고 실행기에 가며, 쓸 수 없는 강도는 기본값이 된다', async () => {
    await http('/api/settings/cursor', { toAi: true });
    const from = runs.length;
    await ask({ topic: '어느 모델로 검토할지 정한다', chats: [{ name: '보안', background: 'Claude Code', model: 'opus', effort: 'max' }] });
    const at = (key, role) => `[data-turn-${key}="${role}"]`;
    await waitFor(async () => /^보안 백그라운드 Claude Code, Opus, 최대 /.test(await text('[data-turn-row="보안"]')), 'AI 가 고른 모델과 강도');
    assert.deepEqual([await valueOf(at('model', '보안')), await valueOf(at('effort', '보안'))], ['opus', 'max']);
    await choose(at('assign', '검토'), 'background:codex');
    await waitFor(() => hostEval(`document.querySelector('${at('model', '검토')}')?.disabled === false`), 'Codex 의 모델');
    assert.equal(await hostEval(`document.querySelector('${at('model', '검토')}').options[0].textContent`), '기본값 (GPT-6-Sol)');
    const picked = async () => { const b = (await turns(doc)).members.find((m) => m.name === '검토').background; return [b.model, b.effort]; };
    const pickOf = async (key, value, saved) => {
      await waitFor(() => hostEval(`document.querySelector('${at(key, '검토')}')?.disabled === false`), `${key} 을 고를 수 있음`);
      await choose(at(key, '검토'), value);
      await waitFor(async () => JSON.stringify(await picked()) === JSON.stringify(saved), `${key} ${value} 저장`);
    };
    // 키보드로 이어서 고른다. 답을 기다리는 동안에도 뒤에도 초점이 그 칸에 남는다
    const focused = () => hostEval(`document.activeElement.getAttribute('data-home-field')`);
    const press = async (key) => { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: key === 'ArrowDown' ? 40 : 38 }); };
    slow = 300;
    await hostEval(`document.querySelector('${at('model', '검토')}').focus()`);
    await press('ArrowDown');
    await waitFor(() => hostEval(`document.querySelector('${at('model', '검토')}').getAttribute('aria-disabled') === 'true'`), '답을 기다림');
    assert.equal(await focused(), 'turn-model-검토');
    await waitFor(async () => (await picked())[0] === 'gpt-6-sol', '첫째 모델');
    await waitFor(() => hostEval(`!turnUi.busy`), '답이 옴');
    assert.equal(await focused(), 'turn-model-검토');
    await press('ArrowDown');
    await waitFor(async () => (await picked())[0] === 'gpt-5.6-luna-long-model-name', '둘째 모델');
    await waitFor(() => hostEval(`!turnUi.busy`), '답이 옴');
    assert.equal(await focused(), 'turn-model-검토');
    slow = 0;
    await pickOf('model', '', [undefined, undefined]);
    await pickOf('effort', 'ultra', [undefined, 'ultra']);
    await pickOf('model', 'gpt-5.6-luna-long-model-name', ['gpt-5.6-luna-long-model-name', undefined]);
    await pickOf('effort', 'medium', ['gpt-5.6-luna-long-model-name', 'medium']);
    await looks('10d-긴-모델-이름', '[data-turn-row="검토"]');
    await pickOf('model', 'gpt-6-sol', ['gpt-6-sol', 'medium']);
    await pickOf('effort', 'high', ['gpt-6-sol', 'high']);
    await waitFor(async () => /^검토 백그라운드 Codex, GPT-6-Sol, 높음 준비됨/.test(await text('[data-turn-row="검토"]')), '고른 것');
    assert.match(await text('[data-turn-part="background"]'), /Claude Code 는 내 Claude 구독.*Codex 는 내 ChatGPT 구독/);
    assert.match(await text('[data-permissions="검토"]'), /이 버전의 Codex에서는/);
    await looks('10e-모델과-강도', '[data-turn-row="검토"]');
    await looks('10f-백그라운드-칸', '[data-turn-part="background"]');
    // 창을 연 사이에 고른 모델이 없어졌다. 시작을 거절하고, 다시 고르면 시작한다
    const all = codex.models;
    codex.models = all.map((m) => (m.id === 'gpt-6-sol' ? { ...m, id: 'gpt-7-sol', name: 'GPT-7-Sol' } : m));
    await enabled('start');
    await click('[data-turn="start"]');
    await waitFor(async () => /모델과 강도를 다시 고르세요/.test(await text('[data-turn="error"]')), '거절');
    await waitFor(() => hostEval(`document.querySelector('${at('model', '검토')}').selectedOptions[0].textContent === 'gpt-6-sol, 지금 쓸 수 없음'`), '없어진 모델');
    await looks('10g-없어진-모델', '[data-turn-row="검토"]');
    codex.models = all;
    await waitFor(() => hostEval(`document.querySelector('${at('model', '검토')}').selectedOptions[0].textContent === 'GPT-6-Sol'`), '돌아온 모델');
    await click('[data-permission-web="검토"]');
    await click('[data-permission-read="검토"]');
    await click('[data-permission-folder="검토"]');
    await send('Input.insertText', { text: project });
    await click('[data-permission-check="검토"]');
    await enabled('start');
    await click('[data-turn="start"]');
    await waitFor(() => running().length === 2, '둘을 켬');
    const sent = runs.slice(from).map((r) => [r.engine, r.model, r.effort, r.folder, r.account]).sort();
    assert.deepEqual(sent, [['claude', 'opus', 'max', null, 'hash-1'], ['codex', 'gpt-6-sol', 'high', project, 'hash-2']]);
    assert.equal(runs.slice(from).find((r) => r.engine === 'codex').policy.webFetch, true);
    await band(/검토 역할이 백그라운드에서 답하는 중 \(Codex, GPT-6-Sol, 높음, \d+초\) 보안 역할이 백그라운드에서 답하는 중 \(Claude Code, Opus, 최대, \d+초\)/, '답하는 중');
    await looks('10h-둘이-답하는-중');
    // 새로 연 화면은 모델의 목록을 읽지 않았다. 그래도 이름이 나온다
    await open(core.keys.human);
    await band(/\(Codex, GPT-6-Sol, 높음, \d+초\).*\(Claude Code, Opus, 최대, \d+초\)/, '다시 연 화면의 이름');
    // 휴대폰에는 상태만 가고 모델과 강도는 가지 않는다
    const phone = await http('/api/participants', { kind: 'human', name: '휴대폰 2' });
    await http(`/api/documents/${doc}/participants`, { participant: phone.participant.id, allowed: true });
    const given = (await http(`/api/documents/${doc}/turns`, undefined, phone.key)).turns.background;
    assert.deepEqual(given, [{ name: '검토', app: 'Codex', state: 'running' }, { name: '보안', app: 'Claude Code', state: 'running' }]);
    const [one, two] = ['codex', 'claude'].map((e) => running().find((r) => r.engine === e));
    codex.pays = 'key';
    one.end({ cause: 'limit', note: '' });
    await band(/검토 역할의 백그라운드 AI\(Codex, GPT-6-Sol, 높음\)가 멈췄습니다\. Codex 사용 한도를 모두 썼습니다\..*지금 로그인은 답할 때마다 API 요금/, 'Codex 의 까닭과 바뀐 요금');
    await looks('10i-Codex-가-멈춤');
    await click('[data-turn-retry="검토"]');
    await waitFor(() => running().length === 2, '다시 켬');
    const again = running().find((r) => r.engine === 'codex');
    assert.deepEqual([again.model, again.effort], ['gpt-6-sol', 'high']);
    codex.pays = 'plan';
    await answer(again, doc);
    await answer(two, doc);
    await band(/진행하는 대화가 다음 차례를 정하는 중/, '둘 다 답함');
    await click('[data-turn="stop"]');
    await band(/멈췄습니다/, '멈춤');
  });

  await step('Codex도 폴더 읽기를 따로 허락한다. 로그인하지 않았으면 Codex의 말로 알린다', async () => {
    await ask({ topic: '코덱스만으로 검토한다', members: ['검토'], chats: [{ name: '검토', background: 'Codex', effort: 'low' }] });
    await waitFor(() => text('[data-turn-part="background"]'), '백그라운드 칸');
    assert.equal(await hostEval(`document.querySelector('[data-permission-read="검토"]').checked`), false);
    assert.doesNotMatch(await text('[data-turn-part="background"]'), /Claude/);
    await looks('10j-Codex-만');
    Object.assign(codex, { ready: false, why: 'signed_out' });
    await waitFor(async () => /codex login/.test(await text('[data-turn-row="검토"]')), '로그인하라는 말');
    await waitFor(() => hostEval(`document.querySelector('[data-turn-model="검토"]').disabled && document.querySelector('[data-turn-effort="검토"]').disabled`), '모델과 강도를 고를 수 없음');
    await looks('10k-Codex-로그인');
    Object.assign(codex, { ready: true, why: null });
    await enabled('start');
    await click('[data-turn="decline"]');
    await waitFor(async () => (await text('#turnDialog')) === '', '닫힘');
  });

  await step('두 앱의 요청 이유와 권한을 구분하고, 거절된 웹 기능을 알려 준다', async () => {
    await ask({
      topic: '모바일 앱 출시 전에 확인할 내용을 정한다',
      members: ['자료 조사', '문구 검토'],
      chats: [
        { name: '자료 조사', background: 'Claude Code', model: 'Sonnet', permissions: { webSearch: { reason: '최신 시장 자료를 찾습니다.' } } },
        { name: '문구 검토', background: 'Codex' },
      ],
    });
    await enabled('start');
    const check = '[data-permission-search="자료 조사"]';
    const first = '[data-permissions="자료 조사"]';
    const other = '[data-permissions="문구 검토"]';
    assert.match(await text(first), /최신 시장 자료를 찾습니다\./);
    assert.doesNotMatch(await text(other), /최신 시장/);
    assert.equal(await hostEval(`document.querySelectorAll('.background-permissions input:checked').length`), 0);
    await click(check);
    await waitFor(async () => /검색 결과는 볼 수 있지만.*외부로 나갈 수 있습니다/.test(await text(first)), '선택한 권한 안내');
    assert.doesNotMatch(await text(other), /외부로 나갈 수 있습니다/);
    await size({ ...WIDE, height: 1560 });
    for (const theme of ['light', 'dark']) {
      await scheme(theme);
      await sleep(200);
      const box = await hostEval(`(() => {
        const modal = document.querySelector('#turnDialog .box');
        const rect = modal.getBoundingClientRect();
        const colors = [...modal.querySelectorAll('[data-permissions] legend')].map((e) => getComputedStyle(e).color);
        return { distinct: new Set(colors).size, fits: modal.scrollHeight <= modal.clientHeight + 1,
          clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 } };
      })()`);
      assert.equal(box.distinct, 2, 'Claude Code와 Codex에 서로 다른 색을 쓴다');
      assert.ok(box.fits, '큰 화면에서 두 역할과 횟수를 모두 볼 수 있다');
      const frame = await send('Page.captureScreenshot', { format: 'png', clip: box.clip });
      fs.writeFileSync(path.join(shots, `turns-background-13-권한-전체-${theme}.png`), Buffer.from(frame.data, 'base64'));
    }
    await size(WIDE);
    await scheme('light');
    await sleep(150);
    await click('[data-turn="start"]');
    await waitFor(() => running().length === 2, '백그라운드 AI 둘');
    const one = running().find((r) => r.engine === 'claude');
    assert.deepEqual(one.policy, { kind: 'discussion', webSearch: true, webFetch: false, files: false });
    assert.equal(running().find((r) => r.engine === 'codex').policy.webSearch, false);
    one.end({ cause: 'permission', note: 'WebSearch' });
    await band(/자료 조사 역할.*Claude Code에서 웹 검색 요청을 거절했습니다/, '거절된 기능');
    assert.doesNotMatch(await text('#turnBand'), /WebSearch/);
    await click('[data-turn="stop"]');
    await band(/멈췄습니다/, '멈춤');
  });

  await step('영어 화면: AI 가 말대로 채운 백그라운드와 폴더, API 요금, 답하는 중', async () => {
    claude.pays = 'key';
    await http('/api/settings/cursor', { toAi: true });
    await open(core.keys.human, 'en');
    await ask({ topic: 'Build a mobile app first?', words: ['What should we build first?'], members: ['Review', 'Design'], chats: [{ name: 'Review', background: 'Claude Code', model: 'Sonnet', effort: 'xhigh' }], folder: project });
    await waitFor(() => text('[data-turn-part="background"]'), '백그라운드 칸');
    assert.equal(await hostEval(`document.querySelector('[data-permission-read="Review"]').checked`), false);
    assert.ok((await text('[data-permissions="Review"]')).includes(project));
    assert.match(await text('[data-permission-warning="Review"]'), /permission issue could stop/);
    assert.match(await text('[data-turn-row="Review"]'), /^Review Claude Code in the background, Sonnet, Extra high Ready/);
    assert.match(await text('[data-turn-part="background"]'), /charged to your API account/);
    await looks('11-영어');
    await click('[data-turn-drop="Design"]');
    await enabled('start');
    await click('[data-turn="start"]');
    await band(/Review is answering in the background \(Claude Code, Sonnet, Extra high, \d+ s\)/, '답하는 중');
    await click('[data-turn="permissions"]');
    await click('[data-turn-revoke="Review"]');
    await band(/Permission for this role has been revoked/, '허락 취소');
    await waitFor(() => running().length === 0, '실행 종료');
    await click('[data-turn-retry="Review"]');
    await waitFor(() => running().length === 1, '다시 허락');
    running()[0].end({ cause: 'login', note: '' });
    await band(/Claude Code is not signed in\..*Try again/, '멈춤');
    assert.match(await text('#turnBand'), /the discussion ends 30 minutes after it stopped.*Skip this turn/);
    assert.equal(await hostEval(`document.querySelectorAll('[data-turn-out]').length`), 0, '마지막 하나는 뺄 수 없다');
    await looks('12-영어-멈춤');
    await click('[data-turn="stop"]');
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
