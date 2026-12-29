// 여러 AI 대화의 토론을 시작하고 멈추는 확인 창과 띠(turn-taking.md 6절)를 실제 코어와 브라우저로 본다. npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/turns.check.mjs
// 임시 데이터 폴더와 포트 0 으로 코어를 이 프로세스에 켠다. AI 대화는 흉내(MCP 연결)이고, 깨울 수 있는 상태는 aic watch 가 여는 알림 연결
// (events?chat=)과 가짜 Codex 상태로 만든다. 실제 Claude 와 Codex 는 부르지 않는다. 사람이 하는 일(대화 고르기, 복사, 시작, 멈추기, 닫기)은 화면의 버튼을 눌러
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
process.env.AIC_CURSOR_QUIET_MS = '20000'; // 도는 토론에서 두고 간 커서를 거두는 시간. 원래는 2분이다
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
// 처음부터 켜져 있는 커서 넘기기를 끈 AIC 에서 본다(cursor.md 6절 8번)
fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'data', 'settings.json'), '{"cursorToAi":false}');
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

/** 따로 도는 플러그인 화면(sandbox)의 세션. */
const frames = new Set();
function send(method, params = {}, sessionId = undefined) {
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
async function hostEval(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function click(selector) {
  await waitFor(() => hostEval(`document.querySelector(${JSON.stringify(selector)})?.getClientRects().length > 0`), selector);
  await hostEval(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'nearest' })`);
  // 막 열린 창이 내용을 채우며 버튼을 옮기는 사이에 누르면 빗나간다. 자리가 멈춘 뒤에 누른다
  const where = () => hostEval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e?.getClientRects().length) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const p = await waitFor(async () => {
    const before = await where();
    await sleep(60);
    const now = await where();
    return before && now && before.x === now.x && before.y === now.y ? now : null;
  }, `${selector} 의 자리`);
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
}
const text = (selector) => hostEval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e && e.getClientRects().length ? e.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`);
const fits = () => hostEval(`document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#turnBand *, #turnDialog *, #talkDialog *')].every((e) => { const r = e.getBoundingClientRect(); return !r.width || r.right <= innerWidth + 1; })`);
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
  const call = async (tool, args) => {
    const raw = await (await rpc('tools/call', { name: tool, arguments: args })).text();
    const j = JSON.parse(raw.startsWith('{') ? raw : /^data: (.*)$/m.exec(raw)[1]);
    const out = j.result.content.map((c) => c.text ?? '').join('\n');
    return out.startsWith('{') ? JSON.parse(out) : out;
  };
  /** 대화창을 닫은 것처럼 연결을 끝낸다. */
  call.close = async () => void (await (await fetch(`${core.url}/mcp`, { method: 'DELETE', headers })).text());
  return call;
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
/** [고치기] 로 줄을 편다. 이미 펴 있으면 그대로 둔다. */
const edit = async (key) => {
  const at = `[data-turn-edit="${key}"]`;
  await waitFor(() => hostEval(`Boolean(document.querySelector(${JSON.stringify(at)}))`), at);
  if (await hostEval(`document.querySelector(${JSON.stringify(at)}).getAttribute('aria-expanded') === 'false'`)) await click(at);
};
/** 불러온 구성에서 고른 대화. 진행이 먼저다. 고르는 칸은 준비된 줄에서 접혀 있다. */
const setNow = () => hostEval(`[['', turnOpen.set.lead], ...turnOpen.set.roles.map((r) => [r.key, r.ref])]`);
/** 창이 넘치지 않아 모두 한눈에 보인다. */
const allSeen = () => hostEval(`(() => { const b = document.querySelector('#turnDialog .box'); return [b.scrollHeight, b.clientHeight]; })()`).then(([all, seen]) => assert.ok(all <= seen + 1, `창이 넘친다 ${all} > ${seen}`));
const enabled = (name) => waitFor(() => hostEval(`document.querySelector('[data-turn="${name}"]')?.disabled === false`), `${name} 을 누를 수 있음`);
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
    if (m.method === 'Target.attachedToTarget') frames.add(m.params.sessionId);
    if (m.method === 'Target.detachedFromTarget') frames.delete(m.params.sessionId);
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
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

  // 앞의 단계들은 커서를 바로 넘기는 설정을 끈 때를 본다. 영어 화면의 단계에서 창의 버튼으로 켠다
  await http('/api/settings/cursor', { toAi: false });
  await step('AI 가 토론을 요청하면 확인 창이 스스로 열린다. 초점은 제목이고 [시작] 은 눌리지 않으며 주제는 글자로만 보인다', async () => {
    assert.equal(await text('#turnBand'), '');
    await say(control, doc, { do: 'ask', topic: '<b>모바일 앱</b>을 먼저 만들지, 웹 화면을 다듬을지 정한다', after: 'new', words: ['처음 말씀'], members: ['검토', '보안'], rounds: 3 });
    await waitFor(() => text('#turnDialog'), '확인 창');
    assert.equal(await hostEval('document.activeElement.id'), 'turnTitle');
    assert.equal(await hostEval(`document.querySelector('[data-turn="start"]').disabled`), true);
    assert.match(await text('#turnDialog'), /<b>모바일 앱<\/b>을 먼저/);
    assert.equal(await text('[data-turn="why"]'), '아직 시작할 수 없습니다. 들어오지 않은 AI: 검토, 보안');
    assert.match(await text('[data-turn="cursor-off"]'), /설정이 꺼져 있습니다.*켜기$/);
    await shot('01-요청');
  });

  await step('[복사] 한 줄을 대화에 넣으면 새로 고치지 않아도 상태가 바뀌고, 고른 횟수와 초점이 남는다', async () => {
    await click('[data-turn-paste="검토"]');
    await waitFor(copiedLine, '복사');
    assert.match(await text('#turnCopied'), /"검토" 역할을 맡길 대화창/);
    await hostEval(`(() => { const s = document.querySelector('[data-turn="rounds"]'); s.focus(); s.value = '2'; s.dispatchEvent(new Event('change')); })()`);
    await say(review, doc, { do: 'join', as: asOf(await copiedLine()) }, []);
    await waitFor(async () => (await hostEval(`document.querySelector('[data-turn-row="검토"]').dataset.state`)) === 'stuck', '검토가 들어옴');
    assert.match(await text('[data-turn-row="검토"]'), /^검토 Claude Code.*깨울 수 없음.*aic watch 를 켜 줘/);
    assert.deepEqual(await hostEval(`[document.querySelector('[data-turn="rounds"]').value, document.activeElement.dataset.turn]`), ['2', 'rounds']);
    // 100회를 고르면 경고가 바로 나오고, 창 안에 보인다
    const rounds = (n) => hostEval(`(() => { const s = document.querySelector('[data-turn="rounds"]'); s.value = '${n}'; s.dispatchEvent(new Event('change')); })()`);
    assert.equal(await text('[data-turn="rounds-warn"]'), '');
    await rounds(100);
    assert.equal(await text('[data-turn="rounds-warn"]'), '100회는 몇 시간이 걸릴 수 있고 AI 사용량을 많이 씁니다. 모두 합의하면 먼저 끝나고, [멈추기] 로 언제든 멈출 수 있습니다.');
    await shot('02-100회-경고');
    await size(NARROW);
    await sleep(200);
    assert.equal(await fits(), true, '경고가 좁은 창에서 넘치지 않는다');
    await shot('02-100회-경고-좁은-창');
    await size(WIDE);
    await rounds(2);
    assert.equal(await text('[data-turn="rounds-warn"]'), '');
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
    await click('[data-turn-paste="보안"]');
    await waitFor(async () => (await copiedLine())?.includes('보안-'), '누르면 바로 복사됨');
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
    assert.equal(await text('#turnBand'), 'AI 토론 1/2회 답을 기다리는 AI: 검토(Claude Code), 보안(Codex) 토론을 시작했습니다. 참가자들이 먼저 답하고, 모두 답하면 진행하는 대화가 이어받습니다. 몇 분 걸릴 수 있으니 그대로 두어도 됩니다. 바라는 것이 있으면 언제든 진행을 맡은 "Claude Code" 대화창에 말하세요. 예: "3회 더 해", "비용도 따져 봐", "이제 정리해" 5회 더 하기 처음 말씀 보기 멈추기');
    assert.equal((await turns(doc)).rounds, 2);
    await shot('05-도는-띠');
  });

  await step('답할 때마다 띠가 바뀌고, 진행 대화의 글과 다음 회가 이어진다', async () => {
    await say(review, doc, { do: 'answer' });
    await waitFor(async () => /기다리는 AI: 보안\(Codex\) 토론을 시작했습니다\. 참가자들이 먼저 답하고, 모두 답하면 진행하는 대화가 이어받습니다\. 몇 분 걸릴 수 있으니 그대로 두어도 됩니다\. 바라는 것이 .* 5회 더 하기 처음 말씀 보기 멈추기/.test(await text('#turnBand')), '하나만 남음');
    await say(security, doc, { do: 'answer' });
    await waitFor(async () => /진행하는 대화가 다음 차례를 정하는 중/.test(await text('#turnBand')), '진행 대화의 차례');
    await say(control, doc, { do: 'give', to: ['검토', '보안'] });
    await waitFor(async () => /^AI 토론 2\/2회/.test(await text('#turnBand')), '2회');
    assert.doesNotMatch(await text('#turnBand'), /시작했습니다/, '첫 답이 모두 오면 시작했다는 글은 없어진다');
  });

  const inFrame = async (expression) => {
    for (const s of frames) {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true }, s).catch(() => null);
      if (r?.result?.value) return r.result.value;
    }
    return null;
  };
  const press = async (find) => {
    const where = async () => {
      const at = await inFrame(`(() => { const e = ${find}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      const f = await hostEval(`(() => { const r = document.getElementById('view').getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
      return at && { x: f.x + at.x, y: f.y + at.y };
    };
    // 띠가 줄거나 플러그인 화면이 다시 그려지는 사이에 누르면 빗나간다. 자리가 멈춘 뒤에 누른다
    const at = await waitFor(async () => {
      const before = await where();
      await sleep(200);
      const now = await where();
      return before && now && before.x === now.x && before.y === now.y ? now : null;
    }, `플러그인 화면의 ${find}`);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  };
  /** 초점이 있는 곳에 글쇠 하나를 친다. */
  const key = async (k, code) => {
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code: `Key${k.toUpperCase()}`, windowsVirtualKeyCode: code, ...(type === 'keyDown' ? { text: k } : {}) });
  };
  const holder = async () => (await http(`/api/documents/${doc}/instances`)).cursor?.holder ?? null;
  await step('조용한 대화와 사람의 커서를 기다리는 대화를 이름과 함께 알린다', async () => {
    await http(`/api/documents/${doc}/cursor`, { action: 'edit' });
    const refused = await security('apply_operation', { document: doc, request_id: 'held', base_revision: await base(doc), steps: [{ op: 'log.add', input: { title: '글', decided: '생각' } }], turn: { do: 'answer' } });
    assert.equal(refused.reason, 'cursor_with_person', JSON.stringify(refused));
    await hostEval('window.__ahead = 4 * 60 * 1000; refreshTurns()');
    await waitFor(async () => /보안\(Codex\) 의 글이 커서를 기다립니다\. .*AIC 가 저절로 넘기고/.test(await text('#turnBand')), '커서를 기다림');
    assert.doesNotMatch(await text('#turnBand'), /조용합니다/, '5분까지는 알리지 않는다');
    await hostEval('window.__ahead = 6 * 60 * 1000; refreshTurns()');
    await waitFor(async () => /검토\(Claude Code\) 의 대화가 6분째 조용합니다\. 오래 걸리는 일을 하고 있을 수 있습니다\. 30분마다 진행하는 대화가/.test(await text('#turnBand')), '조용함');
    assert.equal(await hostEval(`document.getElementById('turnBand').classList.contains('attention')`), false);
    await shot('06-커서와-조용한-대화');
    await scheme('dark');
    await shot('06-커서와-조용한-대화-어두운-화면');
    await size(NARROW);
    await sleep(200);
    assert.equal(await fits(), true);
    await shot('06-커서와-조용한-대화-좁은-창');
    await size(WIDE);
    await scheme('light');
    await hostEval('window.__ahead = 0; refreshTurns()');
    await http(`/api/documents/${doc}/cursor`, { action: 'done' });
    await waitFor(async () => !/커서를 기다립니다/.test(await text('#turnBand')), '커서가 풀림');
  });

  await step('사람이 플러그인 화면에서 치는 동안에는 커서를 거두지 않고, 멈추면 저절로 거두어 까닭을 보인다. 쓰던 글은 남는다', async () => {
    await press(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '+ 메모')`);
    await press(`document.querySelector('[data-field="title"]')`);
    await click('#cursorBtn');
    await waitFor(async () => /고치는 동안 AI 토론은 기다립니다/.test(await text('#cursorNote')), '도는 토론의 줄');
    await shot('06-커서를-쥔-동안');
    await sleep(500);
    await press(`document.querySelector('[data-field="title"]')`);
    const refused = await security('apply_operation', { document: doc, request_id: 'held-2', base_revision: await base(doc), steps: [{ op: 'log.add', input: { title: '글', decided: '생각' } }], turn: { do: 'answer' } });
    assert.equal(refused.reason, 'cursor_with_person', JSON.stringify(refused));
    // 저장하지 않고 글자만 친다. 정한 시간(20초)을 넘긴다
    for (let i = 0; i < 26; i += 1) {
      await key('a', 65);
      await sleep(1000);
      assert.equal(await holder(), 'human', `${i}초째`);
    }
    await waitFor(async () => (await holder()) === null, '커서를 거둠', 40000);
    await waitFor(async () => /^2분 동안 고치지 않아 .*쓰던 글은 화면에 그대로 있습니다/.test(await text('#cursorNote')), '까닭');
    assert.match(String(await inFrame(`document.querySelector('[data-field="title"]').value`)), /^a{20,}$/);
    await shot('06-커서를-거둔-뒤');
  });

  await step('띠의 글: 조용한 진행 대화와 하나 남은 참가자, 묻는 중, 건너뜀, 빠진 까닭, 깨울 수 없는 대화, 영어. 넓은 창과 좁은 창에 들어간다', async () => {
    // 30분 가까이 기다릴 수 없어, 코어가 준 상태를 화면에서만 바꿔 그린다
    const states = {
      '진행-대화가-조용함': `v.waiting = []; v.members.forEach((m) => { m.holds = false; }); Object.assign(v.control, { holds: true, wakeable: true, quietSince: at })`,
      '하나-남은-참가자가-조용함': `v.waiting = ['검토']; Object.assign(v.members[0], { holds: true, wakeable: true, quietSince: at }); Object.assign(v.members[1], { holds: false, dropped: 'quiet' })`,
      '깨울-수-없음': `v.waiting = ['검토']; Object.assign(v.members[0], { holds: true, wakeable: true, quietSince: new Date().toISOString() }); Object.assign(v.members[1], { holds: false, wakeable: false, note: 'codex_stopped' })`,
      '묻는-중': `v.waiting = ['검토']; v.asking = ['검토']; Object.assign(v.control, { holds: true, wakeable: true, quietSince: new Date().toISOString() }); Object.assign(v.members[0], { holds: true, wakeable: true, quietSince: new Date(Date.now() - 31 * 60_000).toISOString() }); Object.assign(v.members[1], { holds: false, wakeable: false, skipped: true })`,
      '빠진-까닭': `v.waiting = []; const [one] = v.members; Object.assign(one, { holds: false, wakeable: true }); v.members = [one, ...['lead', 'person', 'closed', 'silent'].map((out, i) => ({ ...one, name: 'AI-' + i, dropped: 'quiet', out }))]`,
    };
    // 글과, 노란색인가와, [이번 차례 건너뛰기] 와 [토론에서 빼기] 의 수
    const wants = {
      '진행-대화가-조용함': [/7분째 조용합니다\. AIC 는 12시간까지 기다립니다\. .*\[멈추기\] 를 누르세요/, /quiet for 7 minutes\. AIC waits up to 12 hours\./, true, [0, 0]],
      '하나-남은-참가자가-조용함': [/7분째 조용합니다\. .*그대로 두어도 됩니다/, /quiet for 7 minutes\. It may be busy/, false, [1, 0]],
      '깨울-수-없음': [/지금 깨울 수 없는 AI: 보안\(Codex\)\. .*30분마다 진행하는 대화가 어떻게 할지 정합니다/, /cannot be woken now\. .*decides every 30 minutes/, false, [0, 1]],
      '묻는-중': [/이번 차례를 건너뛴 AI: 보안\(Codex\)\. .*31분째 조용합니다\. .*진행하는 대화가 정하는 중입니다/, /Skipped this turn: .*quiet for 31 minutes\. .*is deciding whether to wait/, false, [1, 1]],
      '빠진-까닭': [/진행하는 대화가 뺀 AI: AI-0.*화면에서 뺀 AI: AI-1.*닫혀서 빠진 AI: AI-2.*12시간 동안 답이 없어 빠진 AI: AI-3/, /Taken out by the chat that leads: AI-0.*on the screen: AI-1.*was closed: AI-2.*after 12 hours without an answer: AI-3/, false, [0, 0]],
    };
    const real = await hostEval('JSON.stringify(turnsNow)');
    for (const language of ['ko', 'en']) {
      if (language === 'en') await open(core.keys.human, 'en');
      for (const [name, change] of Object.entries(states)) {
        await hostEval(`(() => { const v = JSON.parse(${JSON.stringify(real)}); const at = new Date(Date.now() - 7 * 60_000).toISOString(); ${change}; turnsNow = v; renderTurnBand(); })()`);
        const band = await text('#turnBand');
        const [ko, en, attention, count] = wants[name];
        assert.match(band, language === 'ko' ? ko : en);
        assert.equal(await hostEval(`document.getElementById('turnBand').classList.contains('attention')`), attention, name);
        assert.deepEqual(await hostEval(`['skip', 'out'].map((b) => document.querySelectorAll('#turnBand [data-turn-' + b + ']').length)`), count, name);
        // 역할과 대화 이름은 AI 가 쓴 그대로라 뺀다
        if (language === 'en') assert.doesNotMatch(band.replaceAll('검토', '').replaceAll('보안', ''), /[가-힣]/);
        await shot(`06-${name}-${language}`);
        await size(NARROW);
        await sleep(150);
        assert.equal(await fits(), true, name);
        await shot(`06-${name}-${language}-좁은-창`);
        await size(WIDE);
      }
    }
    await open(core.keys.human);
  });

  await step('모두 합의하고 끝나면 까닭이 남고 [닫기] 는 새로 고쳐도 숨어 있다', async () => {
    await say(review, doc, { do: 'answer', agree: true });
    reviewWatch.abort();
    await waitFor(async () => /지금 깨울 수 없는 AI: 검토\(Claude Code\)/.test(await text('#turnBand')), 'watch 가 꺼짐');
    await say(security, doc, { do: 'answer', agree: true });
    await say(control, doc, { do: 'finish', result: { answer: '결론' } });
    await waitFor(async () => /모두 합의하고 끝났습니다/.test(await text('#turnBand')), '끝');
    await shot('07-끝');
    await click('[data-turn="close"]');
    await waitFor(async () => (await text('#turnBand')) === '', '닫힘');
    await open(core.keys.human);
    assert.equal(await text('#turnBand'), '');
  });

  await step('영어 화면', async () => {
    await open(core.keys.human, 'en');
    await say(control, doc, { do: 'ask', topic: 'Mobile app first, or polish the web screen?', after: 'new', words: ['Mobile or web?'], members: ['Review', 'Security'] }, []);
    await waitFor(() => text('#turnDialog'), '확인 창');
    await edit('role:Review');
    await click('[data-turn-paste="Security"]');
    await say(review, doc, { do: 'join', as: asOf((await turns(doc)).members[0].pasteLine) }, []);
    await waitFor(() => text('[data-turn-row="Review"] .help'), '들어옴');
    assert.ok(await hostEval(`document.querySelector('[data-turn-line="Security"]')?.value.length > 0`), '펼친 글은 다시 그려도 펼쳐 있다');
    // 역할 이름과 앞 토론의 주제는 AI 가 쓴 그대로라 뺀다. 이름을 적지 않은 대화는 앞 토론의 역할로 부른다
    assert.doesNotMatch(((await text('#turnDialog')) + (await text('#turnBand'))).replaceAll('검토', '').replaceAll('보안', '').replaceAll('<b>모바일 앱</b>을 먼저 만들지, 웹 화면을 다듬을지 정한다', ''), /[가-힣]/);
    await shot('08-영어');
    await scheme('dark');
    await size(NARROW);
    await sleep(200);
    assert.equal(await fits(), true);
    await shot('08-영어-어두운-좁은-창');
    await size(WIDE);
    await scheme('light');
    // 꺼진 커서 설정을 창에서 켠다(rawdev 2026-12-25). 다른 곳에서 끄고 켜도 창이 따라 바뀐다
    await click('[data-turn="cursor-on"]');
    await waitFor(async () => (await http('/api/settings')).cursorToAi === true && (await text('[data-turn="cursor-off"]')) === '', '켜짐');
    assert.equal(await hostEval('document.activeElement.id'), 'turnTitle');
    await http('/api/settings/cursor', { toAi: false });
    await waitFor(() => text('[data-turn="cursor-off"]'), '다시 꺼짐');
    await http('/api/settings/cursor', { toAi: true });
    await waitFor(async () => (await text('[data-turn="cursor-off"]')) === '', '다시 켜짐');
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
    await waitFor(async () => /^AI 토론 1\/5회 답을 기다리는 AI: Review, Security 토론을 시작했습니다\. 참가자들이 먼저 답하고, 모두 답하면 진행하는 대화가 이어받습니다\. 몇 분 걸릴 수 있으니 그대로 두어도 됩니다\. 멈추기$/.test(await text('#turnBand')), '띠');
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

  await step('플러그인 화면의 버튼으로 AIC 의 창을 열고, 열린 대화를 골라 진행과 역할을 정해 바로 시작한다', async () => {
    const made = await control('create_document', { title: '가게 회의', plugin: 'aic.discussion' });
    const work = (await http(`/api/starts/${encodeURIComponent(made.start)}/choose`, { title: made.title })).start.document;
    for (const c of [control, review]) await c('read_changes', { document: work });
    const [leads] = [await watch(work, 1), await watch(work, 2)];
    await security('start_work', { client: 'codex', codex_thread: uuid(3) });
    // 다른 토론에 든 대화. 고를 수 없다
    const far = await chat('claude-code', { 'x-aic-chat': uuid(7) });
    await far('read_changes', { document: doc });
    await watch(doc, 7);
    await say(far, doc, { do: 'ask', topic: '다른 이야기', after: 'new', words: ['처음 말씀'], members: ['가'] });
    await http('/api/settings/language', { language: 'ko' });
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${core.url}/#key=${core.keys.human}` });
    await waitFor(() => hostEval(`document.getElementById('workTitle')?.textContent.length > 0`), '화면');
    await hostEval(`openDocument(${JSON.stringify(work)})`);
    await waitFor(() => hostEval(`document.getElementById('workTitle')?.textContent === '가게 회의' && !document.getElementById('view').hidden`), '작업이 열림', 20000);
    await press(`document.querySelector('[data-field="discuss"]')`);
    await send('Input.insertText', { text: '두 번째 가게를 열까' });
    await press(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '토론 준비하기')`);
    await waitFor(() => text('#turnDialog'), 'AIC 의 창');
    assert.equal(await hostEval(`document.querySelector('[data-turn="open-topic"]').value`), '두 번째 가게를 열까');
    const rows = () => hostEval(`[...document.querySelectorAll('[data-turn-chat]')].map((r) => ({ name: r.dataset.turnChat, state: r.dataset.state, text: r.innerText.replace(/\\s+/g, ' '), off: r.querySelector('input').disabled, ref: r.querySelector('input').dataset.turnPick }))`);
    const list = await waitFor(async () => { const r = await rows(); return r.length >= 4 ? r : null; }, '대화의 목록');
    assert.ok(!(await hostEval('document.documentElement.outerHTML')).includes('00000000-0000-4000'), '화면에 대화의 번호가 없다');
    const busy = list.find((r) => r.state === 'busy');
    assert.ok(busy?.off && /다른 토론에 참가하는 중/.test(busy.text), JSON.stringify(list));
    const here = list.filter((r) => !r.text.includes('작업: '));
    const codex = list.find((r) => r.name.endsWith('(Codex)')); // 앞 토론에서 맡은 역할로 부른다
    assert.equal(here.length, 2, JSON.stringify(list));
    assert.equal(await hostEval(`document.querySelector('[data-turn="open-start"]').disabled`), true);
    await click(`[data-turn-pick="${here[0].ref}"]`);
    await click(`[data-turn-pick="${here[1].ref}"]`);
    // 글자를 눌러도 골라진다
    await click(`[data-turn-chat="${codex.name}"] .who span`);
    const picked = () => hostEval(`[...document.querySelectorAll('[data-turn-pick]:checked')].map((e) => e.dataset.turnPick)`);
    assert.deepEqual((await picked()).sort(), [here[0].ref, here[1].ref, codex.ref].sort());
    // 진행을 control 대화로 정한다. 어느 줄이 그 대화인지는 이름과 번호로만 안다
    const chats = (await http(`/api/documents/${work}/turn-chats`)).chats;
    assert.equal(chats.filter((c) => c.here).length, 2);
    await shot('12-시작하는-창');
    // 한글을 조합하다가 다른 것을 누른다. 조합이 끝나며 다시 그려도 누른 체크와 라디오가 바뀌고, 누른 칸에 초점이 간다
    const topicField = '[data-turn="open-topic"]';
    const compose = async (selector) => {
      await click(selector);
      await send('Input.imeSetComposition', { text: '토', selectionStart: 1, selectionEnd: 1 });
      assert.equal(await hostEval('turnOpen.composing'), true);
    };
    const checked = (selector) => hostEval(`document.querySelector(${JSON.stringify(selector)}).checked`);
    const settle = () => sleep(600);
    const pickCodex = `[data-turn-pick="${codex.ref}"]`;
    for (const want of [false, true]) {
      await compose(topicField);
      await click(pickCodex);
      await settle();
      assert.equal(await checked(pickCodex), want, '조합하다 누른 체크');
    }
    const led = await hostEval('turnOpen.lead');
    for (const ref of [codex.ref, led]) {
      await compose(topicField);
      await click(`[data-turn-lead="${ref}"]`);
      await settle();
      assert.deepEqual([await hostEval('turnOpen.lead'), await checked(`[data-turn-lead="${ref}"]`)], [ref, true], '조합하다 누른 라디오');
    }
    await compose(topicField);
    await click(`[data-turn-role="${codex.ref}"]`);
    await settle();
    assert.equal(await hostEval('document.activeElement.dataset.turnRole'), codex.ref, '조합하다 누른 칸에 초점이 있다');
    await compose(`[data-turn-role="${codex.ref}"]`);
    await click(topicField);
    await settle();
    assert.equal(await hostEval('document.activeElement.dataset.turn'), 'open-topic');
    // 마우스를 누르고 있거나 빈칸 키를 누르고 있는 사이에 목록이 바뀐다
    const changed = `turnChats.list = turnChats.list.map((c) => ({ ...c, lastAt: new Date().toISOString() })); renderTurns()`;
    const box = await hostEval(`(() => { const e = document.querySelector('${pickCodex}'); e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...box, button: 'left', clickCount: 1 });
    await hostEval(changed);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...box, button: 'left', clickCount: 1 });
    await settle();
    assert.equal(await checked(pickCodex), false, '누르는 사이에 목록이 바뀐 체크');
    await hostEval(`document.querySelector('${pickCodex}').focus()`);
    const space = { key: ' ', code: 'Space', windowsVirtualKeyCode: 32 };
    await send('Input.dispatchKeyEvent', { type: 'keyDown', text: ' ', ...space });
    await hostEval(changed);
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...space });
    await settle();
    assert.equal(await checked(pickCodex), true, '빈칸 키로 누르는 사이에 목록이 바뀐 체크');
    // 긴 주제는 칸이 늘어 모두 보인다. 좁은 창에서도 주의할 것과 까닭과 버튼이 늘 보이고, 다시 그려도 보던 곳이 그대로다
    await click(topicField);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2, commands: ['selectAll'] });
    await send('Input.insertText', { text: '두 번째 가게를 열까 '.repeat(15).trim() });
    await size(NARROW);
    await sleep(200);
    await hostEval(changed);
    assert.equal(await hostEval(`(() => { const e = document.querySelector('${topicField}'); return e.scrollHeight <= e.clientHeight; })()`), true, '주제가 모두 보인다');
    const inView = (selector) => hostEval(`(() => { const b = document.querySelector('#turnDialog .box').getBoundingClientRect(); const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return r.height > 0 && r.top >= b.top && r.bottom <= b.bottom + 1; })()`);
    await hostEval(`document.querySelector('#turnDialog .box').scrollTop = 0`);
    for (const selector of ['#turnDialog .turn-note', '[data-turn="open-start"]']) assert.equal(await inView(selector), true, selector);
    await shot('12-긴-주제-좁은-창');
    const kept = await hostEval(`(() => { const b = document.querySelector('#turnDialog .box'); b.scrollTop = b.scrollHeight; const at = b.scrollTop; ${changed}; return [document.activeElement.dataset.turn, at, b.scrollTop]; })()`);
    assert.ok(kept[1] > 50 && kept[1] === kept[2] && kept[0] === 'open-topic', `다시 그려도 보던 곳이 그대로다 ${JSON.stringify(kept)}`);
    await size(WIDE);
    await click(topicField);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2, commands: ['selectAll'] });
    await send('Input.insertText', { text: '두 번째 가게를 열까' });
    await click(`[data-turn-role="${codex.ref}"]`);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2, commands: ['selectAll'] });
    // 한 글자씩 친다. 다시 그리며 빈칸을 잃지 않는다
    for (const c of '반대 의견') await send('Input.insertText', { text: c });
    assert.equal(await hostEval('document.activeElement.value'), '반대 의견');
    // 목록이 바뀌어 다시 그려도 고른 것과 적던 글과 초점이 남는다. 고른 대화가 닫히면 시작하지 못한다
    leads.abort();
    await waitFor(async () => (await rows()).some((r) => r.ref === here[0].ref || r.ref === here[1].ref ? r.state === 'stuck' : false), '깨울 수 없게 됨', 20000);
    assert.deepEqual(await hostEval(`[document.activeElement.dataset.turnRole, document.activeElement.value]`), [codex.ref, '반대 의견']);
    assert.match(await text('[data-turn="open-why"]'), /지금 참가할 수 없는 대화가 있습니다/);
    await watch(work, 1);
    await waitFor(() => hostEval(`!document.querySelector('[data-turn="open-start"]').disabled`), '다시 시작할 수 있음', 10000);
    await scheme('dark');
    await size(NARROW);
    await sleep(200);
    assert.equal(await fits(), true, '좁은 창에서 옆으로 넘치지 않는다');
    await shot('13-시작하는-창-어두운-좁은-창');
    await size(WIDE);
    await scheme('light');
    await click('[data-turn="open-start"]');
    await waitFor(async () => (await text('#turnDialog')) === '', '시작');
    assert.equal(await text('#turnBand'), 'AI 토론 진행하는 대화가 여는 글을 쓰는 중입니다. 토론을 시작했습니다. 여는 글이 나오면 참가자들이 답합니다. 몇 분 걸릴 수 있으니 그대로 두어도 됩니다. 바라는 것이 있으면 언제든 진행을 맡은 "Claude Code" 대화창에 말하세요. 예: "3회 더 해", "비용도 따져 봐", "이제 정리해" 5회 더 하기 처음 말씀 보기 멈추기');
    const v = await turns(work);
    assert.deepEqual([v.state, v.openedBy, v.topic, v.members.length, v.members.some((m) => m.name === '반대 의견' && m.app === 'Codex')], ['running', 'person', '두 번째 가게를 열까', 3 - 1, true], JSON.stringify(v));
    await shot('14-여는-글을-쓰는-띠');
    // 진행하는 대화가 한 요청으로 주제와 여는 글을 쓴다
    const waits = await Promise.all([1, 2].map(async (n) => [n, (await http(`/api/documents/${work}/waiting?chat=${uuid(n)}`, undefined, core.keys.ai)).turn]));
    const [n, turn] = waits.find(([, x]) => x);
    assert.equal(turn.opening.topic, '두 번째 가게를 열까');
    const lead = n === 1 ? control : review;
    await say(lead, work, { do: 'give', to: turn.opening.members }, [{ op: 'topic.add', input: { title: turn.opening.topic }, as: '$t' }, { op: 'topic.say', input: { topic: '$t', text: '두 번째 가게를 열지 정합시다.' } }]);
    await waitFor(async () => /답을 기다리는 AI/.test(await text('#turnBand')), '참가자의 차례');
    await waitFor(() => inFrame(`/두 번째 가게를 열까[\\s\\S]*원문 1개/.test(document.body.innerText)`), '플러그인 화면의 여는 글');
    await shot('15-토론');
    await click('[data-turn="stop"]');
    await waitFor(async () => /멈췄습니다/.test(await text('#turnBand')), '멈춤');
  });

  await step('AI 가 요청한 토론의 역할을 목록에서 골라 넣는다', async () => {
    const work = await hostEval('documentId');
    await say(control, work, { do: 'ask', topic: '이름을 정하자', after: 'new', words: ['처음 말씀'], members: ['검토'] }, [{ op: 'topic.add', input: { title: '이름' }, as: '$t' }, { op: 'topic.say', input: { topic: '$t', text: '이름을 정합시다.' } }]);
    await waitFor(() => text('#turnDialog'), '확인 창');
    const pick = '[data-turn-assign="검토"]';
    await edit('role:검토');
    const ref = await waitFor(() => hostEval(`[...document.querySelectorAll('${pick} option')].find((o) => o.value && !o.disabled)?.value`), '고를 대화');
    await hostEval(`(() => { const s = document.querySelector('${pick}'); s.focus(); s.value = ${JSON.stringify(ref)}; s.dispatchEvent(new Event('change')); })()`);
    await waitFor(async () => (await turns(work)).members[0].joined, '들어옴');
    await waitFor(() => hostEval(`document.querySelector('${pick}').value === ${JSON.stringify(ref)} && !document.querySelector('[data-turn="start"]').disabled`), '시작할 수 있음');
    await shot('16-목록에서-고름');
    // 모두 준비된 창을 닫은 뒤에는 플러그인 화면이 [시작] 이 있는 창을 다시 열지 못한다. 띠로 초점만 간다
    await click('[data-turn="later"]');
    await press(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '새 토론')`);
    await press(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '토론 준비하기')`);
    await waitFor(() => hostEval(`document.activeElement.id === 'turnBand'`), '띠');
    assert.equal(await text('#turnDialog'), '');
    assert.equal((await turns(work)).state, 'waiting');
    await click('[data-turn="open"]');
    await click('[data-turn="decline"]');
    await waitFor(async () => (await text('#turnDialog')) === '', '닫힘');
  });

  const scrollTo = (selector) => hostEval(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'start' })`);
  const looks = async (name, at) => {
    for (const [n, s, mode] of [['', WIDE, 'light'], ['-좁은-창', NARROW, 'light'], ['-어두운-좁은-창', NARROW, 'dark'], ['-어두운-화면', WIDE, 'dark']]) {
      await size(s);
      await scheme(mode);
      await sleep(200);
      assert.equal(await fits(), true, `${name}${n} 가 옆으로 넘치지 않는다`);
      if (at) await scrollTo(at);
      await shot(`${name}${n}`);
    }
    await size(WIDE);
    await scheme('light');
  };

  await step('앞 토론의 대화를 다시 쓴다: 여는 창은 구성을 불러와 채우고, AI 의 요청에는 미리 들어 있으며 1초 뒤에 [시작] 이 켜진다', async () => {
    const work = await hostEval('documentId');
    // [새 토론] 은 누를 때마다 펴고 접는다. 앞 단계에서 편 칸이 그대로 있으므로 다시 누르지 않는다
    await press(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '토론 준비하기')`);
    await waitFor(() => hostEval(`Boolean(document.querySelector('[data-turn="setup"]'))`), '불러오는 칸');
    assert.equal(await hostEval(`document.querySelectorAll('[data-turn-pick]:checked').length`), 0, '미리 고르지 않는다');
    await shot('17-앞-토론으로-채우기-앞');
    await choose('[data-turn="setup"]', 'last');
    const filled = await setNow();
    assert.deepEqual([filled.length, filled.every(([, ref]) => ref), filled.some(([name]) => name === '반대 의견')], [3, true, true]);
    assert.equal(await hostEval(`document.querySelectorAll('[data-set-chat]').length`), 0, '준비된 줄에는 고르는 칸이 없다');
    await shot('17-앞-토론으로-채움');
    await size(NARROW);
    await sleep(200);
    assert.equal(await fits(), true, '좁은 창에서 옆으로 넘치지 않는다');
    await shot('17-앞-토론으로-채움-좁은-창');
    await size(WIDE);
    await click('[data-turn="open-close"]');
    await waitFor(async () => (await text('#turnDialog')) === '', '닫힘');
    const asked = await say(control, work, { do: 'ask', topic: '이름을 다시 정하자', after: 'new', words: ['처음 말씀'], members: ['반대 의견'] }, [{ op: 'topic.add', input: { title: '이름 다시' }, as: '$t' }, { op: 'topic.say', input: { topic: '$t', text: '다시 정합시다.' } }]);
    assert.match(asked.turn.note, /반대 의견/);
    // 창이 나타난 순간부터 [시작] 이 켜질 때까지를 화면 안에서 잰다
    const held = await hostEval(`new Promise((done) => { let at = 0; const t = setInterval(() => { const b = document.querySelector('#turnDialog [data-turn="start"]'); if (!b) return; at ||= performance.now(); if (!b.disabled) { clearInterval(t); done(performance.now() - at); } }, 10); })`);
    assert.ok(held > 800 && held < 3000, `${held}`);
    assert.match(await text('#turnDialog'), /앞 토론과 같은 대화/);
    assert.equal((await turns(work)).members[0].joinedBy, 'before');
    await shot('18-앞-토론과-같은-대화');
    // 앞 토론의 대화가 들어 있어도 [고치기] 없이 새 대화창의 대화로 바꾼다(rawdev 2026-12-25)
    const row = '[data-turn-row="반대 의견"]';
    const before = await text(row);
    await hostEval(`navigator.clipboard.writeText('')`);
    await click('[data-turn-paste="반대 의견"]');
    await waitFor(async () => (await copiedLine())?.includes('반대 의견-'), '복사');
    await sleep(3500); // 대화의 목록을 다시 읽고 그려도 안내가 남는다
    assert.match(await text('#turnCopied'), /"반대 의견" 역할을 맡길 대화창/);
    await looks('18-붙여-넣을-글');
    const fresh = await chat('claude-code', { 'x-aic-chat': uuid(21) });
    await fresh('start_work', { client: 'claude-code' });
    await say(fresh, work, { do: 'join', as: asOf(await copiedLine()) }, []);
    await watch(work, 21);
    await waitFor(async () => (await text('#turnCopied')) === '' && !(await hostEval(`Boolean(document.querySelector('[data-turn-line="반대 의견"]'))`)), '새 대화가 들어와 안내를 내림');
    assert.notEqual(await text(row), before);
    assert.doesNotMatch(await text(row), /앞 토론과 같은 대화/);
    assert.equal((await turns(work)).members[0].joinedBy, 'line');
    await click('[data-turn="decline"]');
    await waitFor(async () => (await text('#turnDialog')) === '', '닫힘');
  });

  // ---- 토론에 전하는 말(discussion-context.md) ----
  const long = (head) => (head + ' 규칙에 매이지 말고 넓게 찾아 줘. 그 장소가 왜 좋은지도 적어 줘.\n').padEnd(1990, '우리 플러그인을 쓸 사람이 모이는 곳이면 작은 곳도 좋다. ');
  const crew = [review, security];
  let talks = null; // 이 단계들의 작업
  const lastTalk = async () => (await http(`/api/documents/${talks}/turns?talks=1`)).talks;
  const startNow = async (talk) => {
    const v = await waitFor(async () => { const x = await turns(talks); return x?.startable ? x : null; }, '모두 준비됨');
    const r = await http(`/api/documents/${talks}/turns`, { action: 'start', id: v.id, seen: v.seen, ...(talk ? { talk } : {}) });
    assert.equal(r.turns?.state, 'running', JSON.stringify(r));
  };
  const speech = (title) => [{ op: 'topic.add', input: { title }, as: '$t' }, { op: 'topic.say', input: { topic: '$t', text: '여는 글입니다.' } }];
  const finish = async (answer, aside) => {
    const topic = (await http(`/api/documents/${talks}/turns`)).turns.topic;
    const at = /tp\d+/g;
    const read = JSON.stringify(await control('read_concept', { document: talks }));
    await say(control, talks, { do: 'finish', result: { answer, ...(aside ? { aside } : {}) } }, [{ op: 'topic.say', input: { topic: read.match(at).sort((a, b) => Number(b.slice(2)) - Number(a.slice(2)))[0], text: `${topic}의 결론입니다.` } }]);
  };
  const talkRowAt = (id) => `[data-talk="${id}"]`;
  const box = '#turnDialog .box';


  await step('앞 토론 열 개와 참가자 넷과 긴 말이 있는 요청: 새 토론이면 전해지지 않는다고 알리고, 이어서 하기로 바꾸며, 넓은 창과 좁은 창에 들어간다', async () => {
    const made = await control('create_document', { title: '홍보할 곳', plugin: 'aic.discussion' });
    talks = (await http(`/api/starts/${encodeURIComponent(made.start)}/choose`, { title: made.title })).start.document;
    for (const n of [8, 9]) crew.push(await chat('claude-code', { 'x-aic-chat': uuid(n) }));
    for (const c of [control, ...crew]) await c('read_changes', { document: talks });
    for (const n of [1, 2, 8, 9]) await watch(talks, n);
    const names = ['검토', '보안', '조사', '반대 의견'];
    for (let i = 1; i <= 10; i += 1) {
      await say(control, talks, { do: 'ask', topic: i === 1 ? '플러그인을 알릴 숨은 장소를 분야마다 찾는다' : `${i}번째 이야기: 그 장소 가운데 무엇이 좋은지 가린다`, after: i === 1 ? 'new' : `talk${i - 1}`, words: [long(`말씀 ${i}.`)], members: names }, speech(`토론 ${i}`));
      if (i === 1) for (const [k, m] of (await turns(talks)).members.entries()) await say(crew[k], talks, { do: 'join', as: asOf(m.pasteLine) }, []);
      await startNow();
      if (i < 10) await finish(`분야마다 두 곳씩 골랐다(${i}). `.repeat(20), [{ what: '유료 광고', why: '돈이 드는 일이라 뒤로 미뤘다' }, { what: `해외 모임 ${i}`, why: '시간이 모자랐다' }]);
      else await http(`/api/documents/${talks}/turns`, { action: 'stop', id: (await turns(talks)).id });
      await waitFor(async () => (await lastTalk()).length === i, `기록 ${i}`);
    }
    await http('/api/settings/language', { language: 'ko' });
    await hostEval(`openDocument(${JSON.stringify(talks)})`);
    await waitFor(() => hostEval(`document.getElementById('workTitle')?.textContent === '홍보할 곳' && !document.getElementById('view').hidden`), '작업이 열림', 20000);
    await say(control, talks, { do: 'ask', topic: '그 장소들을 뜻밖의 방법으로 쓰는 생각을 모은다', after: 'new', words: [long('그 장소들을 뜻밖의 방법으로 쓸 생각을 모아 줘.'), '장소마다 하나씩이면 된다', long('게임처럼 만드는 것도 좋다.'), '짧게 적어 줘', '한국 것도 넣어 줘'], leaves_out: [{ what: '장소를 다시 나열하지 않는다', why: '앞 토론에서 이미 나열했다' }], members: names }, speech('뜻밖의 생각'));
    await waitFor(() => text('[data-turn="talk-lost"]'), '전해지지 않는다는 줄');
    assert.match(await text('[data-turn="talk-lost"]'), /^앞 토론 "10번째 이야기.*"\(.*\)의 내용은 이번 AI 들에게 전해지지 않습니다\. 이어서 하기$/);
    assert.match(await text('[data-turn="talk-brief"]'), /^그 장소들을 뜻밖의 방법으로.* 더 보기 그 앞의 말씀 1개 게임처럼 만드는 것도 좋다.* 더 보기 짧게 적어 줘 한국 것도 넣어 줘$/);
    assert.equal(await text('[data-turn="talk-out"]'), 'AI 가 빼자고 한 것: 장소를 다시 나열하지 않는다');
    assert.equal(await fits(), true);
    await waitFor(() => hostEval(`!document.querySelector('[data-turn="start"]').disabled`), '시작할 수 있음');
    await allSeen();
    await looks('20-요청-새-토론');
    await edit('talk');
    assert.equal(await hostEval(`document.querySelectorAll('[data-turn="talk-after"] option').length`), 11);
    await shot('20-요청-전할-내용을-편-뒤');
    // 긴 말은 세 줄이고 [더 보기] 로 모두 본다. 짧은 말에는 버튼이 없다
    const lines = () => hostEval(`(() => { const e = document.querySelector('[data-turn="talk-first"] .talk-text'); return e.clientHeight; })()`);
    const short = await lines();
    assert.ok(short < 80, `${short}`);
    await click('[data-talk-more="word-0"]');
    assert.ok((await lines()) > 400);
    await hostEval('renderTurns()');
    assert.ok((await lines()) > 400, '다시 그려도 펼쳐 있다');
    await click('[data-talk-more="word-0"]');
    assert.equal(await text('[data-talk-more="word-3"]'), '', '세 줄에 드는 말에는 버튼이 없다');
    await size(NARROW);
    await sleep(200);
    assert.equal(await fits(), true, '좁은 창에서 옆으로 넘치지 않는다');
    await shot('20-요청-전할-내용을-편-뒤-좁은-창');
    await size(WIDE);
    // 말이 다섯이라도 지운 처음 말씀과 [되돌리기] 가 접히지 않고, 키보드의 초점도 남는다
    await hostEval(`document.querySelector('${talkRowAt('word-0')}').focus()`);
    await click(talkRowAt('word-0'));
    assert.equal(await text(talkRowAt('word-0')), '되돌리기');
    assert.equal(await hostEval('document.activeElement.dataset.talk'), 'word-0');
    assert.match(await text('[data-turn="talk-first"]'), /^장소마다 하나씩이면 된다/);
    await shot('20-요청-처음-말씀을-지운-뒤');
    await click(talkRowAt('word-0'));
    await click('[data-turn="talk-continue"]');
    assert.equal(await hostEval('document.activeElement.dataset.turn'), 'talk-after', '초점이 창 밖으로 나가지 않는다');
    await waitFor(async () => /^플러그인|^말씀 1\./.test(await text('[data-turn="talk-first"]')), '앞 토론의 처음 말씀');
    assert.match(await text('[data-turn="talk-after-note"]'), /AI 들이 처음 말씀과 앞 결론을 받습니다/);
    await shot('21-요청-이어서');
  });

  await step('지우기, 빼지 않기, 한글로 치는 더 전할 말이 다시 그려도 남고 [시작] 과 함께 코어에 간다', async () => {
    await click(talkRowAt('word-3'));
    await click(talkRowAt('out-0'));
    await click(talkRowAt('aside-talk9-0'));
    assert.equal(await text(talkRowAt('out-0')), '되돌리기');
    const field = '[data-turn="talk-more"]';
    await click(field);
    await send('Input.insertText', { text: '게임은 곁가지다. ' });
    await send('Input.imeSetComposition', { text: '처', selectionStart: 1, selectionEnd: 1 });
    // 조합하는 사이에 알림과 대화 목록이 와도 칸을 새로 만들지 않는다
    await hostEval(`document.querySelector('${field}').mark = 1; refreshTurns().then(() => { turnChats.list = turnChats.list.map((c) => ({ ...c, lastAt: new Date().toISOString() })); renderTurns(); })`);
    await sleep(400);
    assert.deepEqual(await hostEval(`[document.querySelector('${field}').mark, turnUi.composing]`), [1, true]);
    await send('Input.imeSetComposition', { text: '처음', selectionStart: 2, selectionEnd: 2 });
    await send('Input.insertText', { text: '처음 말씀을 잊지 마' });
    await waitFor(() => hostEval(`!turnUi.composing && !document.querySelector('${field}').mark`), '조합이 끝나 다시 그림');
    assert.deepEqual(await hostEval(`[document.activeElement.dataset.turn, document.activeElement.value]`), ['talk-more', '게임은 곁가지다. 처음 말씀을 잊지 마']);
    // 띠를 거쳐 창을 닫았다 열어도 남는다
    await click('[data-turn="later"]');
    await click('[data-turn="open"]');
    await waitFor(async () => (await text(talkRowAt('out-0'))) === '되돌리기', '고른 것이 남음');
    assert.equal(await hostEval(`document.querySelector('${field}').value`), '게임은 곁가지다. 처음 말씀을 잊지 마');
    await scrollTo('[data-talk-row="word-2"]');
    await shot('22-요청-고른-뒤');
    await click('[data-talk-fold="result"] summary');
    await click('[data-talk-fold="before"] summary');
    await scrollTo('[data-talk-fold="result"]');
    await shot('22-요청-앞-결론');
    await scheme('dark');
    await size(NARROW);
    await sleep(200);
    assert.equal(await fits(), true);
    await scrollTo('[data-turn="talk-first"]');
    await shot('22-요청-고른-뒤-어두운-좁은-창');
    await scrollTo('[data-talk-row="out-0"]');
    await shot('22-요청-빼자고-한-것-어두운-좁은-창');
    await size(WIDE);
    await scheme('light');
    await waitFor(() => hostEval(`!document.querySelector('[data-turn="start"]').disabled`), '시작할 수 있음');
    await click('[data-turn="start"]');
    await waitFor(async () => (await text('#turnDialog')) === '', '시작');
    const { talk } = await turns(talks);
    assert.equal(talk.after, 'talk10');
    assert.match(talk.first.text, /^말씀 1\./);
    assert.deepEqual(talk.words.map((w) => [w.by, w.text.slice(0, 12)]), [['ai', '그 장소들을 뜻밖의 방'], ['ai', '장소마다 하나씩이면 된'], ['ai', '게임처럼 만드는 것도 '], ['ai', '한국 것도 넣어 줘'], ['person', '게임은 곁가지다. 처음']]);
    assert.deepEqual(talk.leavesOut.map((x) => [x.what, x.cover]), [['장소를 다시 나열하지 않는다', true], ['유료 광고', true]]);
  });

  await step('띠의 [처음 말씀 보기]: 도는 동안과 끝난 뒤에 읽고, 끝나면 처음 말씀과 결론이 나란히 있다', async () => {
    await click('[data-turn="talk"]');
    await waitFor(() => text('#talkDialog [data-talk-fold="before"]'), '앞의 말');
    assert.match(await text('#talkDialog'), /처음 말씀 말씀 1\..*이번에 하신 말씀.*꼭 다루게 한 것.*유료 광고/);
    assert.equal(await hostEval(`document.activeElement.id`), 'talkTitle');
    await shot('23-처음-말씀-도는-동안');
    await finish('처음에 물으신 것은 숨은 홍보 장소였습니다. 도서관 게시판, 동네 신문, 대학 동아리방이 좋습니다.\n\n남은 것: 해외 모임은 다음에 봅니다.', [{ what: '게임', why: '처음 말씀에서 벗어난다' }]);
    await waitFor(async () => /토론의 결론 처음에 물으신 것은.*AI 들이 미뤄 둔 것 게임/.test(await text('#talkDialog')), '결론');
    const tops = await hostEval(`[...document.querySelectorAll('.talk-pair section')].map((e) => Math.round(e.getBoundingClientRect().top))`);
    assert.equal(tops[0], tops[1], '나란히 있다');
    assert.equal(await fits(), true);
    await shot('24-처음-말씀-끝난-뒤');
    await size(NARROW);
    await sleep(200);
    assert.equal(await fits(), true);
    await shot('24-처음-말씀-끝난-뒤-좁은-창');
    await size(WIDE);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await waitFor(async () => (await text('#talkDialog')) === '', '닫힘');
    await shot('25-끝난-띠');
  });

  await step('화면에서 시작하는 창: 이 화면의 새 토론이 골라져 있고, 말씀의 칸이 주제로 채워지며, 고친 것이 코어에 간다', async () => {
    await hostEval(`openDiscussionFor({ topic: '찾은 장소에 무엇을 붙일까' })`);
    await waitFor(() => text('[data-turn="talk-continues"]'), '앞 토론에 이어서');
    await shot('26-시작하는-창-처음');
    await edit('talk');
    await waitFor(() => text('[data-turn="talk-first"]'), '처음 말씀');
    assert.equal(await hostEval(`document.querySelector('[data-turn="talk-after"]').value`), 'talk11');
    assert.equal(await hostEval(`document.querySelector('[data-turn="talk-more"]').value`), '찾은 장소에 무엇을 붙일까');
    await waitFor(() => hostEval(`Boolean(document.querySelector('[data-turn="setup"]'))`), '불러오는 칸');
    await shot('26-시작하는-창-이어서');
    await choose('[data-turn="setup"]', 'last');
    await click('[data-turn="talk-more"]');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2, commands: ['selectAll'] });
    await send('Input.insertText', { text: long('붙일 글을 써 줘.').slice(0, 1900) });
    assert.equal(await fits(), true);
    const height = await hostEval(`document.querySelector('[data-turn="talk-more"]').offsetHeight`);
    assert.ok(height > 60 && height <= 100, `${height}`);
    await size(NARROW);
    // 긴 글의 가운데를 보며 치는 동안 다시 그려도 보던 곳이 그대로다
    assert.deepEqual(await hostEval(`(() => { const q = () => document.querySelector('[data-turn="talk-more"]'); q().scrollTop = 120; const b = document.querySelector('${box}'); b.scrollTop = 40; renderTurns(); return [q().scrollTop, b.scrollTop]; })()`), [120, 40]);
    await sleep(200);
    assert.equal(await fits(), true);
    await scrollTo('[data-turn="open-topic"]');
    await shot('27-시작하는-창-긴-말-좁은-창');
    await size(WIDE);
    // 창 밖을 눌러 닫아도 적던 글이 남는다
    const typed = await hostEval(`document.querySelector('[data-turn="talk-more"]').value`);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: 6, y: 300, button: 'left', clickCount: 1 });
    await waitFor(async () => (await text('#turnDialog')) === '', '창 밖을 눌러 닫힘');
    await hostEval(`openDiscussionFor({ topic: '찾은 장소에 무엇을 붙일까' })`);
    await waitFor(() => hostEval(`Boolean(document.querySelector('[data-turn="setup"]'))`), '다시 열림');
    await edit('talk');
    assert.equal(await hostEval(`document.querySelector('[data-turn="talk-more"]').value`), typed);
    await choose('[data-turn="setup"]', 'last');
    await hostEval(`(() => { const s = document.querySelector('[data-turn="talk-after"]'); s.value = 'new'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    assert.match(await text('[data-turn="talk-lost"]'), /전해지지 않습니다/);
    await scrollTo('[data-turn="open-topic"]');
    await shot('28-시작하는-창-새로');
    await click('[data-turn="talk-continue"]');
    await waitFor(() => hostEval(`!document.querySelector('[data-turn="open-start"]').disabled`), '시작할 수 있음');
    await click('[data-turn="open-start"]');
    await waitFor(async () => (await text('#turnDialog')) === '', '시작');
    const v = await turns(talks);
    assert.deepEqual([v.topic, v.talk.after, v.talk.words.length, v.talk.words[0].by, v.talk.words[0].text.slice(0, 9)], ['찾은 장소에 무엇을 붙일까', 'talk11', 1, 'person', '붙일 글을 써 줘']);
    await click('[data-turn="stop"]');
    await waitFor(async () => /멈췄습니다/.test(await text('#turnBand')), '멈춤');
    await waitFor(async () => (await lastTalk()).length === 12, '기록');
    // 작업 기록의 한 줄
    await click('[data-turn="talk"]');
    await waitFor(async () => /결론을 쓰지 않고 끝났습니다/.test(await text('#talkDialog')), '결론 없음');
    await click('#talkClose');
  });

  await step('영어 화면의 전할 말', async () => {
    await http('/api/settings/language', { language: 'en' });
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${core.url}/#key=${core.keys.human}` });
    await waitFor(() => hostEval(`document.getElementById('workTitle')?.textContent.length > 0`), '화면');
    await hostEval(`openDocument(${JSON.stringify(talks)})`);
    await waitFor(() => hostEval(`document.getElementById('workTitle')?.textContent === '홍보할 곳' && !document.getElementById('view').hidden`), '작업이 열림', 20000);
    await say(control, talks, { do: 'ask', topic: 'What to write on the boards', after: 'talk12', words: ['From memory: write the text for the boards'], leaves_out: [{ what: 'Paid ads', why: 'They cost money' }], members: ['검토', '보안', '조사', '반대 의견'] }, speech('Boards'));
    await waitFor(() => hostEval(`Boolean(document.querySelector('[data-turn="talk-brief"]')) && !document.querySelector('[data-turn="start"]').disabled`), '확인 창');
    await shot('29-영어-처음');
    await edit('talk');
    assert.match(await text('#turnDialog'), /What they are told.*What you said first.*write the text for the boards.*an AI wrote this from memory.*What the AI wants to leave out.*Paid ads.*Keep it in/);
    await shot('29-영어');
    await click('[data-turn="decline"]');
    await waitFor(async () => (await text('#turnDialog')) === '', '닫힘');
    await hostEval(`openDiscussionFor({ topic: 'What to write on the boards' })`);
    await waitFor(() => text('[data-turn="talk-continues"]'), '시작하는 창');
    await shot('30-영어-시작하는-창');
    await edit('talk');
    await hostEval(`(() => { const s = document.querySelector('[data-turn="talk-after"]'); s.value = 'new'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    assert.match(await text('#turnDialog'), /just say it in your AI chat.*Topic.*What you want.*Last discussion.*Takes part.*Answers/);
    await shot('30-영어-시작하는-창-새로');
    await click('[data-turn="open-close"]');
  });

  // ---- 맡은 일과 저장한 팀(discussion-teams.md) ----
  const JOB = {
    '사실과 숫자 확인': '글에 나온 숫자와 이름과 날짜를 하나씩 찾아 맞는지 봅니다. 확인하지 못한 것은 확인하지 못했다고 적습니다.\n'.padEnd(398, '비슷한 곳과 견주고, 근거가 있는 곳을 함께 적습니다. ') + '끝',
    '반대 의견': '빠진 것과 잘못될 수 있는 것을 찾습니다. 모두 같은 말을 하면 다른 쪽에서 봅니다.',
    '처음 보는 사람의 눈으로 읽는 역할': '이 일을 처음 듣는 사람도 이해할 수 있는지 봅니다. 어려운 말이 나오면 쉬운 말을 함께 적습니다. '.repeat(6).trim(),
    '비용': '돈과 시간이 얼마나 드는지 봅니다.',
  };
  const NAMES = Object.keys(JOB);
  const RULES = '한 번에 열 줄 안쪽으로 쓴다. 근거를 함께 적는다.';
  const clear = () => send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2, commands: ['selectAll'] });
  const fill = async (selector, words) => { await click(selector); await clear(); await send('Input.insertText', { text: words }); };
  const job = (id) => `[data-turn-job="${id}"]`;
  const act = (id, on) => `[data-job-act="${id} ${on}"]`;
  const show = async (doc, title) => {
    await hostEval(`openDocument(${JSON.stringify(doc)})`);
    await waitFor(() => hostEval(`document.getElementById('workTitle')?.textContent === ${JSON.stringify(title)} && !document.getElementById('view').hidden`), '작업이 열림', 20000);
  };

  await step('고른 대화 넷에 맡은 일을 적어 팀으로 저장한다. 조합하는 동안 다시 그리지 않고, 창 밖을 눌러도 적은 것을 잃지 않으며, 저장하면 창도 저장한 팀으로 바뀌고 고른 대화는 그대로다', async () => {
    await http('/api/settings/language', { language: 'ko' });
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${core.url}/#key=${core.keys.human}` });
    await waitFor(() => hostEval(`document.getElementById('workTitle')?.textContent.length > 0`), '화면');
    await show(talks, '홍보할 곳');
    await hostEval(`openDiscussionFor({ topic: '게시판에 붙일 글을 다듬는다' })`);
    const open = await waitFor(() => hostEval(`(() => { const r = [...document.querySelectorAll('[data-turn-pick]')].filter((e) => !e.disabled && !e.closest('label').textContent.includes('작업: ')); return r.length >= 5 && document.querySelector('[data-turn="setup"]') ? r.map((e) => e.dataset.turnPick) : null; })()`), '대화의 목록');
    for (const ref of open.slice(0, 5)) await click(`[data-turn-pick="${ref}"]`);
    const refs = await hostEval(`[...document.querySelectorAll('[data-turn-role]')].map((e) => e.dataset.turnRole)`);
    assert.equal(refs.length, 4);
    for (const [i, ref] of refs.entries()) await fill(`[data-turn-role="${ref}"]`, NAMES[i]);
    await scrollTo('.turn-setup');
    await shot('31-맡은-일이-없는-목록');
    for (const [i, ref] of refs.entries()) {
      if (i === 3) break;
      await edit(`chat:${ref}`);
      assert.equal(await hostEval('document.activeElement.dataset.turnJob'), `chat:${ref}`, '누르면 적는 칸에 초점이 있다');
      await send('Input.insertText', { text: JOB[NAMES[i]] });
    }
    // 한글을 조합하는 사이에 알림과 목록이 와도 칸을 새로 만들지 않고, 끝나면 글과 초점이 남는다
    const last = `chat:${refs[3]}`;
    await edit(last);
    await send('Input.imeSetComposition', { text: '돈', selectionStart: 1, selectionEnd: 1 });
    await hostEval(`document.querySelector(${JSON.stringify(job(last))}).mark = 1; refreshTurns().then(() => { turnChats.list = turnChats.list.map((c) => ({ ...c, lastAt: new Date().toISOString() })); renderTurns(); })`);
    await sleep(400);
    assert.deepEqual(await hostEval(`[document.querySelector(${JSON.stringify(job(last))}).mark, turnOpen.composing]`), [1, true]);
    await send('Input.insertText', { text: JOB['비용'] });
    await waitFor(() => hostEval(`!turnOpen.composing && !document.querySelector(${JSON.stringify(job(last))}).mark`), '조합이 끝나 다시 그림');
    assert.deepEqual(await hostEval('[document.activeElement.dataset.turnJob, document.activeElement.value]'), [last, JOB['비용']]);
    assert.equal(await valueOf(job(`chat:${refs[0]}`)), JOB[NAMES[0]], '400자가 모두 남는다');
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: 6, y: 300, button: 'left', clickCount: 1 });
    assert.notEqual(await text('#turnDialog'), '', '적은 일이 있으면 창 밖을 눌러도 닫히지 않는다');
    await looks('32-맡은-일을-적은-목록', '.turn-setup');
    await click('[data-turn="team-save"]');
    assert.equal(await text('#turnTitle'), '팀으로 저장');
    await click('[data-turn="team-ok"]');
    assert.equal(await text('[data-turn="error"]'), '팀 이름을 적으세요.');
    // 팀 이름도 조합하며 친다
    await click('[data-team-field="name"]');
    await send('Input.imeSetComposition', { text: '홍', selectionStart: 1, selectionEnd: 1 });
    await send('Input.insertText', { text: '홍보 토론 팀' });
    await waitFor(async () => (await text('[data-turn="team-name"]')) === '새 팀으로 저장합니다.', '이름의 줄');
    assert.equal(await valueOf('[data-team-field="name"]'), '홍보 토론 팀');
    await fill('[data-team-field="note-0"]', 'Claude Fable');
    await fill('[data-team-field="rules"]', RULES);
    await choose('[data-turn="team-rounds"]', '3');
    await looks('33-팀으로-저장', '[data-team-field="name"]');
    await scrollTo('[data-team-role="2"]');
    await shot('33-팀으로-저장-아래');
    // Esc 를 눌러도 적은 것이 남고, 저장하는 칸에서 고친 일이 토론에도 간다
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    assert.equal(await text('#turnTitle'), 'AI 토론 시작하기');
    await click('[data-turn="team-save"]');
    assert.deepEqual([await valueOf('[data-team-field="name"]'), await valueOf('[data-team-field="rules"]'), await valueOf('[data-turn="team-rounds"]')], ['홍보 토론 팀', RULES, '3']);
    JOB['비용'] = '돈과 시간이 얼마나 드는지 숫자로 봅니다.';
    await fill('[data-team-field="job-3"]', JOB['비용']);
    await click('[data-turn="team-ok"]');
    await waitFor(async () => (await text('[data-turn="setup-said"]')) === '팀을 저장했습니다: 홍보 토론 팀', '저장');
    assert.deepEqual(await setNow(), [['', open[0]], ...NAMES.map((n, i) => [n, refs[i]])], '고른 대화가 그대로다');
    assert.deepEqual([await valueOf('[data-turn="setup"]'), await valueOf('[data-turn="open-rounds"]'), await text('[data-turn="once"]')], ['team:홍보 토론 팀', '3', '']);
    assert.match(await text('[data-set-row="비용"]'), /숫자로 봅니다/);
    await looks('33-저장한-뒤의-창', '.turn-setup');
    const saved = (await http('/api/talk-teams')).teams;
    assert.deepEqual(saved, [{ name: '홍보 토론 팀', rounds: 3, rules: RULES, roles: NAMES.map((name, i) => ({ name, job: JOB[name], ...(i === 0 ? { note: 'Claude Fable' } : {}) })) }]);
    await enabled('open-start');
    await click('[data-turn="open-start"]');
    await waitFor(async () => (await text('#turnDialog')) === '', '시작');
    assert.deepEqual((await turns(talks)).members.map((m) => [m.name, m.job]), NAMES.map((n) => [n, { text: JOB[n], by: 'person' }]));
    await click('[data-turn="stop"]');
    await waitFor(async () => /멈췄습니다/.test(await text('#turnBand')), '멈춤');
  });

  let other = null;
  await step('다른 작업에서 팀을 불러온다: 대화가 채워지고, 빈 역할이 시작을 막고, 이번에만 고친 일이 코어에 가고, 팀은 그대로다', async () => {
    const made = await control('create_document', { title: '새 가게 홍보', plugin: 'aic.discussion' });
    other = (await http(`/api/starts/${encodeURIComponent(made.start)}/choose`, { title: made.title })).start.document;
    for (const n of [1, 2, 8, 9]) await watch(other, n);
    await show(other, '새 가게 홍보');
    await hostEval(`openDiscussionFor({ topic: '새 가게를 어떻게 알릴까' })`);
    await waitFor(() => hostEval(`document.querySelectorAll('[data-turn="setup"] option').length === 2`), '팀의 목록');
    await choose('[data-turn="setup"]', 'team:홍보 토론 팀');
    await waitFor(() => hostEval(`document.querySelectorAll('[data-set-row]').length === 5`), '불러옴');
    assert.equal(await text('[data-turn="setup-said"]'), '불러온 것: 역할 4개, 답하는 횟수 3회, 늘 지킬 규칙');
    assert.equal(await text('[data-turn="open-why"]'), '진행할 대화를 고르세요.');
    assert.equal(await hostEval(`document.querySelector('[data-turn="open-start"]').disabled`), true);
    assert.equal(await valueOf('[data-turn="open-rounds"]'), '3');
    assert.match(await text(`[data-set-row="${NAMES[0]}"]`), /다른 작업의 대화: 홍보할 곳 준비됨 이번에는 빼기 고치기 글에 나온 숫자와.*더 보기$/);
    assert.equal(await text('[data-turn="elsewhere"]'), '다른 작업의 대화는 이 작업의 파일을 읽지 못할 수 있습니다.');
    await looks('34-불러온-팀');
    await edit(`role:${NAMES[0]}`);
    assert.match(await text(`[data-set-row="${NAMES[0]}"]`), /권장: Claude Fable\. AIC 는 대화의 모델을/);
    await click(`[data-turn-edit="role:${NAMES[0]}"]`);
    // 진행을 고르는데 이미 역할을 맡은 대화면 그 역할이 빈다
    const lead = await hostEval(`[...document.querySelectorAll('[data-set-chat=""] option')].find((e) => e.value === turnOpen.set.roles.find((x) => x.name === '비용').ref).value`);
    await choose('[data-set-chat=""]', lead);
    assert.equal(await text('[data-turn="open-why"]'), '대화를 고르지 않은 역할이 있습니다: 비용. 대화를 고르거나 [이번에는 빼기] 를 누르세요.');
    await scrollTo('[data-set-row="비용"]');
    await shot('35-빈-역할');
    await click('[data-set-drop="비용"]');
    assert.equal(await text('[data-turn="open-why"]'), '');
    assert.equal(await hostEval('document.activeElement.dataset.turnEdit'), `role:${NAMES[2]}`, '초점이 다음 역할에 있다');
    await click('[data-turn="team-save"]');
    assert.match(await text('[data-turn="team-name"]'), /이 팀에서 없어지는 역할: 비용$/);
    await looks('35-없어지는-역할', '[data-team-field="name"]');
    await click('[data-turn="team-back"]');
    // 이름을 바꾸는 칸. 여기서는 처음 이름으로 되돌린다
    await edit('role:반대 의견');
    await fill('[data-set-name="반대 의견"]', NAMES[0]);
    assert.equal(await text('[data-turn="open-why"]'), '역할 이름은 서로 달라야 합니다.');
    await looks('35-이름-바꾸기', '[data-set-row="반대 의견"]');
    await fill('[data-set-name="반대 의견"]', '반대 의견');
    assert.equal(await text('[data-turn="open-why"]'), '');
    await click(`[data-talk-more="job-role:${NAMES[0]}"]`);
    assert.equal(await hostEval(`(() => { const e = document.querySelector('[data-job="role:${NAMES[0]}"] .talk-text'); return e.textContent.length >= 398 && e.scrollHeight <= e.clientHeight + 1; })()`), true, '맡은 일을 모두 볼 수 있다');
    await fill(job('role:반대 의견'), '이번에는 값이 너무 비싸지 않은지만 봅니다.');
    await edit('rules');
    await fill(job('rules'), '이번에는 짧게 쓴다.');
    // 목록을 다시 읽어도 고친 글과 초점이 남는다
    await sleep(2300);
    assert.deepEqual(await hostEval('[document.activeElement.dataset.turnJob, document.activeElement.value]'), ['rules', '이번에는 짧게 쓴다.']);
    await looks('36-이번에만-고침', '[data-set-row="반대 의견"]');
    await scrollTo('[data-job="rules"]');
    await shot('36-규칙');
    await enabled('open-start');
    await click('[data-turn="open-start"]');
    await waitFor(async () => (await text('#turnDialog')) === '', '시작');
    const v = await turns(other);
    assert.deepEqual([v.team, v.rounds, v.rules, v.members.map((m) => m.name), v.members[1].job], ['홍보 토론 팀', 3, { text: '이번에는 짧게 쓴다.', by: 'person' }, NAMES.slice(0, 3), { text: '이번에는 값이 너무 비싸지 않은지만 봅니다.', by: 'person' }]);
    assert.equal((await http('/api/talk-teams')).teams[0].roles[1].job, JOB['반대 의견'], '팀은 그대로다');
    await click('[data-turn="stop"]');
    await waitFor(async () => /멈췄습니다/.test(await text('#turnBand')), '멈춤');
  });

  await step('끝난 뒤 [처음 말씀 보기] 에서 맡은 일을 보고 팀으로 저장하고, 앞 토론과 같게 불러온다', async () => {
    await click('[data-turn="talk"]');
    await waitFor(() => text('#talkDialog [data-turn="team-save"]'), '저장 버튼');
    assert.match(await text('#talkDialog'), /역할과 맡은 일 저장한 팀: 홍보 토론 팀.*반대 의견\(.*\) 이번에는 값이 너무.*늘 지킬 규칙 이번에는 짧게 쓴다/);
    await looks('37-처음-말씀의-맡은-일', '[data-turn="talk-jobs"]');
    await click('#talkDialog [data-turn="team-save"]');
    assert.equal(await valueOf('[data-team-field="note-0"]'), 'Claude Fable');
    // Esc 는 연 곳으로 돌아간다
    const esc = () => send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await esc();
    await waitFor(() => text('#talkDialog'), '돌아옴');
    assert.equal(await text('#turnDialog'), '');
    await waitFor(() => text('#talkDialog [data-turn="team-save"]'), '저장 버튼');
    await click('#talkDialog [data-turn="team-save"]');
    await fill('[data-team-field="name"]', '짧은 팀');
    await click('[data-turn="team-ok"]');
    await waitFor(async () => (await text('#turnDialog')) === '', '저장');
    assert.deepEqual((await http('/api/talk-teams')).teams.map((x) => [x.name, x.roles.length]), [['짧은 팀', 3], ['홍보 토론 팀', 4]]);
    await hostEval(`openDiscussionFor({ topic: '이어서 더 찾자' })`);
    await waitFor(() => hostEval(`document.querySelectorAll('[data-turn="setup"] option').length === 4`), '목록');
    await choose('[data-turn="setup"]', 'last');
    assert.match(await text('[data-set-row="반대 의견"]'), /이번에는 값이 너무/);
    await enabled('open-start');
    // 팀을 지운다. 한 번 묻는다
    await choose('[data-turn="setup"]', 'team:짧은 팀');
    await waitFor(() => hostEval(`turnOpen.set.team === '짧은 팀'`), '불러옴');
    await click('[data-turn="team-save"]');
    await click('[data-turn="team-remove"]');
    await waitFor(() => text('#dialog'), '묻는 창');
    await shot('38-팀-지우기');
    await click('#dialogOk');
    await waitFor(async () => (await text('[data-turn="setup-said"]')) === '팀을 지웠습니다: 짧은 팀', '지움');
    assert.equal((await http('/api/talk-teams')).teams.length, 1);
    await click('[data-turn="open-close"]');
  });

  await step('AI 의 요청: AI 가 쓴 일은 모두 보이고 표시가 있으며 고칠 수 있다. 팀으로 요청하면 규칙과 팀 이름이 나온다', async () => {
    await show(talks, '홍보할 곳');
    const names = NAMES.slice(0, 3);
    await say(control, talks, { do: 'ask', topic: '글의 제목을 정한다', after: (await lastTalk())[0].id, words: ['제목을 정해 줘'], members: names, jobs: [{ name: names[0], job: '제목에 나온 숫자가 맞는지 봅니다. '.repeat(9).trim() }, { name: names[1], job: '제목이 지나친지 봅니다.' }] }, speech('제목'));
    await waitFor(() => text('#turnDialog'), '확인 창');
    assert.equal(await text(`[data-turn-row="${names[0]}"] [data-talk-more]`), '더 보기', '두 줄을 넘는 일은 모두 볼 수 있다');
    assert.doesNotMatch(await text('#turnDialog'), /AI 가 이번에 바꿈/, '팀이 없으면 창의 첫 줄이 알린다');
    await allSeen();
    await looks('39-요청의-맡은-일');
    await edit(`role:${names[2]}`);
    await waitFor(() => text(act('last', `role:${names[2]}`)), '앞 토론의 일 쓰기');
    await click(act('last', `role:${names[2]}`));
    assert.equal(await valueOf(job(`role:${names[2]}`)), JOB[names[2]]);
    await edit(`role:${names[1]}`);
    assert.equal(await hostEval('document.activeElement.dataset.turnJob'), `role:${names[1]}`, '펴면 적는 칸에 초점이 있다');
    await looks('39-요청의-맡은-일을-편-뒤', `[data-turn-row="${names[1]}"]`);
    await fill(job(`role:${names[1]}`), '제목이 짧은지 봅니다.');
    await click('[data-turn="later"]');
    await click('[data-turn="open"]');
    assert.equal(await valueOf(job(`role:${names[1]}`)), '제목이 짧은지 봅니다.', '닫았다 열어도 남는다');
    await enabled('start');
    await click('[data-turn="start"]');
    await waitFor(async () => (await text('#turnDialog')) === '', '시작');
    assert.deepEqual((await turns(talks)).members.map((m) => [m.job.by, m.job.text.slice(0, 11)]), [['ai', '제목에 나온 숫자가 '], ['person', '제목이 짧은지 봅니다'], ['person', JOB[names[2]].slice(0, 11)]]);
    await click('[data-turn="stop"]');
    await waitFor(async () => (await turns(talks)).state === 'ended', '멈춤');
    const team = { do: 'ask', team: '홍보 토론 팀', topic: '둘째 글', after: 'new', words: ['둘째 글도 써 줘'], members: NAMES };
    await say(crew[0], talks, team, speech('둘째 글'));
    await waitFor(() => text('[data-turn="team"]'), '팀 이름');
    assert.match(await text('[data-job="rules"]'), /^한 번에 열 줄/);
    await looks('40-팀으로-요청');
    await edit(`role:${NAMES[0]}`);
    await waitFor(async () => /권장: Claude Fable/.test(await text(`[data-turn-row="${NAMES[0]}"]`)), '권장');
    await click('[data-turn="decline"]');
    await waitFor(async () => (await text('#turnDialog')) === '', '닫힘');
  });

  await step('말로 고친 요청: 열린 창과 닫은 창에 바뀐 것이 나오고, 조합하던 글과 지운 말이 남으며, 말한 대화가 들어 있고, 보지 못한 것으로는 시작하지 않는다', async () => {
    const JOBS = NAMES.map((name) => ({ name, job: `${name}: ${'맡은 일을 이백 글자로 적어 창이 길어지는지 봅니다. '.repeat(8)}`.slice(0, 200).trim() }));
    const change = (turn, steps = []) => say(control, talks, { do: 'change', ...turn }, steps);
    const news = () => text('[data-turn="news"]');
    await say(control, talks, { do: 'ask', topic: '게시판의 글을 다시 다듬는다', after: 'new', words: ['첫 말씀', '둘째 말씀', '셋째 말씀', '넷째 말씀', '다섯째 말씀'].map((x) => `${x}. ${'길게 말하면 한 줄만 보입니다. '.repeat(8)}`), leaves_out: [{ what: '유료 광고', why: '돈이 든다' }, { what: '해외 모임', why: '시간이 없다' }], members: NAMES, jobs: JOBS, rules: RULES, chats: [{ name: NAMES[2], chat: 'Codex' }] }, speech('다듬기'));
    await waitFor(async () => /말씀하신 "Codex"/.test(await text(`[data-turn-row="${NAMES[2]}"]`)), '말한 대화가 들어 있음');
    await enabled('start');
    await allSeen();
    await looks('44-말로-채운-요청');
    // 맡은 일을 한글로 조합하는 동안 AI 가 다른 역할의 일과 횟수를 고친다
    await edit('talk');
    await click(talkRowAt('word-3'));
    await click(talkRowAt('out-0'));
    await edit(`role:${NAMES[1]}`);
    const mine = job(`role:${NAMES[1]}`);
    await fill(mine, '빠진 것을 ');
    await send('Input.imeSetComposition', { text: '찾', selectionStart: 1, selectionEnd: 1 });
    await hostEval(`document.querySelector(${JSON.stringify(mine)}).mark = 1`);
    await change({ rounds: 100, jobs: [{ name: NAMES[0], job: '숫자만 봅니다.' }], words: ['여섯째 말씀'] });
    await waitFor(() => hostEval('turnsNow.changes === 1'), '알림');
    assert.deepEqual([await hostEval(`document.querySelector(${JSON.stringify(mine)}).mark`), await news()], [1, '']);
    await send('Input.insertText', { text: '찾습니다' });
    await waitFor(news, '바뀐 것');
    assert.equal(await news(), `방금 AI 가 바꾼 것: 전할 내용, 횟수, ${NAMES[0]}의 맡은 일`);
    assert.deepEqual(await hostEval('[document.activeElement.dataset.turnJob, document.activeElement.value]'), [`role:${NAMES[1]}`, '빠진 것을 찾습니다']);
    assert.deepEqual([await text(talkRowAt('word-3')), await text(talkRowAt('out-0'))], ['되돌리기', '되돌리기']);
    assert.equal(await text('[data-turn="start"]'), '100회로 시작');
    assert.match(await text('[data-turn="rounds-warn"]'), /^100회는/);
    await click('[data-turn-edit="talk"]');
    await click(`[data-turn-edit="role:${NAMES[1]}"]`);
    assert.match(await text('[data-turn="talk-brief"]'), /여섯째 말씀$/);
    assert.deepEqual([await text('[data-turn="talk-removed"]'), await text('[data-turn="talk-kept"]')], ['내가 지운 말 1개', '꼭 다루게 한 것: 유료 광고']);
    await scrollTo('#turnTitle');
    await looks('45-말로-고친-뒤');
    // 닫은 창은 고치면 다시 열린다. 그 뒤에 바뀐 것만 적는다
    await click('[data-turn="later"]');
    await change({ members: NAMES.slice(0, 3), rounds: 2 });
    await waitFor(news, '다시 열림');
    assert.equal(await news(), '방금 AI 가 바꾼 것: 횟수, 비용 역할을 뺌');
    assert.equal(await text('[data-turn-row="비용"]'), '');
    // [처음 말씀 보기] 를 읽는 동안 고치면 그 창을 닫을 때 열린다. 닫은 Esc 가 새로 연 창까지 닫지 않는다
    await click('[data-turn="later"]');
    await click('#turnBand [data-turn="talk"]');
    await change({ rounds: 3 });
    await waitFor(() => hostEval('turnsNow.rounds === 3'), '알림');
    assert.deepEqual(await hostEval('[turnDialog.hidden, talkDialog.hidden]'), [true, false]);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    assert.deepEqual(await hostEval('[turnDialog.hidden, talkDialog.hidden]'), [false, true]);
    assert.equal(await news(), '방금 AI 가 바꾼 것: 횟수');
    await change({ rounds: 2 });
    // 맞는 대화가 하나가 아니면 비워 두고 고르게 한다
    await change({ chats: [{ name: NAMES[0], chat: '없는 제목' }] });
    await waitFor(async () => /"없는 제목" 대화를 넣지 못했습니다/.test(await text(`[data-turn-row="${NAMES[0]}"]`)), '고르라는 글');
    assert.equal(await hostEval(`document.querySelector('[data-turn="start"]').disabled`), true);
    await looks('46-고를-대화');
    // 비운 역할에 앞의 대화가 고른 것으로 남지 않는다
    assert.equal(await hostEval(`document.querySelector('[data-turn-assign="${NAMES[0]}"]').value`), '');
    const ref = await waitFor(() => hostEval(`[...document.querySelectorAll('[data-turn-assign="${NAMES[0]}"] option')].find((o) => o.value && !o.disabled)?.value`), '고를 대화');
    await choose(`[data-turn-assign="${NAMES[0]}"]`, ref);
    await enabled('start');
    const old = (await turns(talks)).seen;
    await change({ topic: '새로 정한 주제' });
    const refused = await http(`/api/documents/${talks}/turns`, { action: 'start', id: (await turns(talks)).id, seen: old });
    assert.equal(refused.reason, 'turn_changed', JSON.stringify(refused));
    await waitFor(async () => (await text('[data-turn="topic"]')) === '새로 정한 주제', '바뀐 주제');
    await enabled('start');
    await click('[data-turn="start"]');
    await waitFor(async () => (await text('#turnDialog')) === '', '시작');
    const v = await turns(talks);
    assert.deepEqual([v.topic, v.rounds, v.members.filter((m) => !m.dropped).map((m) => m.job.text), v.talk.words.length], ['새로 정한 주제', 2, ['숫자만 봅니다.', '빠진 것을 찾습니다', JOBS[2].job], 4]);
    await click('[data-turn="stop"]');
    await waitFor(async () => /멈췄습니다/.test(await text('#turnBand')), '멈춤');
  });

  await step('읽지 못하는 팀의 파일은 그렇다고 알리고 저장하는 버튼이 없다. 영어 화면', async () => {
    const file = path.join(tmp, 'data', 'teams.json');
    const kept = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, '{ 고치다 만 글');
    await hostEval(`openDiscussionFor({ topic: 'x' })`);
    await waitFor(() => text('[data-turn="team-unreadable"]'), '읽지 못함');
    await choose('[data-turn="setup"]', 'last');
    assert.equal(await text('[data-turn="team-save"]'), '');
    await scrollTo('.turn-setup');
    await shot('41-읽지-못하는-팀');
    await click('[data-turn="open-close"]');
    assert.equal(fs.readFileSync(file, 'utf8'), '{ 고치다 만 글');
    fs.writeFileSync(file, kept);
    await http('/api/settings/language', { language: 'en' });
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${core.url}/#key=${core.keys.human}` });
    await waitFor(() => hostEval(`document.getElementById('workTitle')?.textContent.length > 0`), '화면');
    await show(other, '새 가게 홍보');
    await hostEval(`openDiscussionFor({ topic: 'How to tell people about the new shop' })`);
    await waitFor(() => hostEval(`document.querySelectorAll('[data-turn="setup"] option').length === 3`), '목록');
    await choose('[data-turn="setup"]', 'team:홍보 토론 팀');
    await waitFor(() => hostEval(`document.querySelectorAll('[data-set-row]').length === 5`), '불러옴');
    await edit('role:비용');
    await looks('42-영어-불러온-팀', '.turn-setup');
    await click('[data-turn="team-save"]');
    await looks('43-영어-팀으로-저장', '[data-team-field="name"]');
    await click('[data-turn="team-back"]');
    await click('[data-turn="open-close"]');
  });

  await step('조용한 참가자를 화면에서 건너뛰고 뺀다: 다시 그려도 초점이 남고, 늦은 답은 받고, 마지막 하나와 원격 사람에게는 빼는 버튼이 없다', async () => {
    const made = await control('create_document', { title: '조용한 참가자', plugin: 'aic.process-log' });
    const work = (await http(`/api/starts/${encodeURIComponent(made.start)}/choose`, { title: made.title })).start.document;
    for (const n of [1, 2]) await watch(work, n);
    await http('/api/settings/language', { language: 'ko' });
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${core.url}/#key=${core.keys.human}` });
    await waitFor(() => hostEval(`document.getElementById('workTitle')?.textContent.length > 0`), '화면');
    await show(work, '조용한 참가자');
    await say(control, work, { do: 'ask', topic: '무엇을 먼저 할지 정한다', after: 'new', words: ['무엇을 먼저 할까'], members: ['검토', '보안'], rounds: 3 });
    for (const [i, who] of [review, security].entries()) await say(who, work, { do: 'join', as: asOf((await turns(work)).members[i].pasteLine) }, []);
    await enabled('start');
    await click('[data-turn="start"]');
    await waitFor(async () => (await turns(work)).state === 'running', '시작');
    const count = () => hostEval(`['skip', 'out'].map((b) => document.querySelectorAll('#turnBand [data-turn-' + b + ']').length)`);
    const ahead = (minutes) => hostEval(`window.__ahead = ${minutes} * 60 * 1000; refreshTurns()`);
    assert.deepEqual(await count(), [0, 0], '막 시작한 참가자에게는 없다');
    await ahead(7);
    await waitFor(async () => (await count()).join() === '2,2', '두 참가자의 버튼');
    await looks('50-조용한-참가자');
    // 1분이 지나 글이 바뀌면 띠를 다시 그린다. 초점은 같은 버튼에 있다
    await hostEval(`window.__was = document.querySelector('[data-turn-skip="보안"]'); window.__was.focus()`);
    await ahead(8);
    await waitFor(async () => /8분째 조용합니다/.test(await text('#turnBand')), '1분 뒤');
    assert.deepEqual(await hostEval(`[window.__was.isConnected, document.activeElement.dataset.turnSkip]`), [false, '보안']);
    // 글쇠로 건너뛴다. 누른 버튼이 없어지면 초점은 띠에 있다
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
    await waitFor(async () => (await turns(work)).members[1].skipped === true, '코어에서 건너뜀');
    await waitFor(async () => /이번 차례를 건너뛴 AI: 보안\(Codex\)\. 하던 일을 마치면 답이 다음 회에 들어갑니다/.test(await text('#turnBand')), '건너뛴 줄');
    assert.equal(await hostEval('document.activeElement.id'), 'turnBand');
    assert.deepEqual([(await turns(work)).waiting, await count()], [['검토'], [1, 1]]);
    await looks('51-건너뛴-뒤');
    // 늦은 답도 받는다
    await say(security, work, { do: 'answer' });
    await waitFor(async () => !/건너뛴 AI/.test(await text('#turnBand')), '늦은 답');
    assert.deepEqual([(await turns(work)).members[1].answers, (await turns(work)).waiting], [1, ['검토']]);
    // 원격 사람에게는 버튼이 없고, 요청해도 거절된다
    const phone = await http('/api/participants', { kind: 'human', name: '다른 휴대폰' });
    assert.equal((await http(`/api/documents/${work}/participants`, { participant: phone.participant.id, allowed: true })).ok, true);
    await size(NARROW);
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${core.url}/#key=${phone.key}` });
    await waitFor(async () => /답을 기다리는 AI: 검토/.test(await text('#turnBand')), '원격 사람의 띠', 20000);
    await ahead(40);
    await sleep(500);
    assert.deepEqual([await count(), await hostEval('turnsNow.limited')], [[0, 0], true]);
    await shot('52-휴대폰');
    const id = (await turns(work)).id;
    for (const action of ['skip', 'drop']) assert.equal((await http(`/api/documents/${work}/turns`, { action, id, member: '검토' }, phone.key)).ok, false, action);
    assert.deepEqual((await turns(work)).waiting, ['검토']);
    // 조용한 참가자를 빼면 까닭이 남고, 마지막 하나는 뺄 수 없다
    await size(WIDE);
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${core.url}/#key=${core.keys.human}` });
    await waitFor(() => hostEval(`document.getElementById('workTitle')?.textContent.length > 0`), '화면');
    await show(work, '조용한 참가자');
    await ahead(7);
    await click('[data-turn-out="검토"]');
    await waitFor(async () => /진행하는 대화가 다음 차례를 정하는 중입니다\. .*화면에서 뺀 AI: 검토\(Claude Code\)/.test(await text('#turnBand')), '뺀 줄');
    assert.deepEqual([(await turns(work)).members[0].out, (await turns(work)).control.holds], ['person', true]);
    const lead = await control('read_changes', { document: work });
    assert.ok(JSON.stringify(lead).length > 0);
    await say(control, work, { do: 'give', to: ['보안'] });
    await waitFor(async () => (await turns(work)).waiting.join() === '보안', '하나 남은 참가자의 차례');
    await ahead(7);
    await waitFor(async () => (await count()).join() === '1,0', '건너뛰기만 있다');
    await looks('53-마지막-참가자');
    await click('[data-turn-skip="보안"]');
    await waitFor(async () => (await turns(work)).control.holds, '진행 대화의 차례');
    await click('[data-turn="stop"]');
    await waitFor(async () => /멈췄습니다/.test(await text('#turnBand')), '멈춤');
  });

  await step('빠진 참가자를 [다시 넣기] 로 넣는다: 이름마다 버튼이 있고, 누르면 다음 차례부터 답한다는 줄이 차례를 받을 때까지 있으며, 닫힌 채 돌아오면 붙여 넣을 글이 있다', async () => {
    const PHONE = { ...NARROW, width: 390 };
    const both = async (name) => {
      for (const [n, s] of [['넓은-창', WIDE], ['390', PHONE]]) {
        await size(s);
        await sleep(200);
        assert.equal(await fits(), true, `${name} 가 ${n} 에서 옆으로 넘치지 않는다`);
        await shot(`${name}-${n}`);
      }
      await size(WIDE);
      await sleep(200);
    };
    const cost = await chat('claude-code', { 'x-aic-chat': uuid(31) });
    const made = await control('create_document', { title: '빠진 참가자', plugin: 'aic.process-log' });
    const work = (await http(`/api/starts/${encodeURIComponent(made.start)}/choose`, { title: made.title })).start.document;
    for (const n of [1, 2]) await watch(work, n);
    const costWatch = await watch(work, 31);
    const home = async (language = 'ko') => {
      await http('/api/settings/language', { language });
      await send('Page.navigate', { url: 'about:blank' });
      await send('Page.navigate', { url: `${core.url}/#key=${core.keys.human}` });
      await waitFor(() => hostEval(`document.getElementById('workTitle')?.textContent.length > 0`), '화면');
      await show(work, '빠진 참가자');
    };
    await home();
    await say(control, work, { do: 'ask', topic: '무엇을 먼저 할지 정한다', after: 'new', words: ['무엇을 먼저 할까'], members: ['검토', '보안', '비용'], rounds: 3 });
    for (const [i, who] of [review, security, cost].entries()) await say(who, work, { do: 'join', as: asOf((await turns(work)).members[i].pasteLine) }, []);
    await enabled('start');
    await click('[data-turn="start"]');
    // 누른 [시작] 의 답이 화면에 닿기 전에 밖에서 빼면, 늦게 온 그 답이 앞의 상태를 다시 그린다
    await waitFor(() => hostEval(`turnsNow?.state === 'running' && !turnUi.busy`), '시작');
    const backs = () => hostEval(`[...document.querySelectorAll('#turnBand [data-turn-back]')].map((b) => [b.innerText, b.getAttribute('aria-label')])`);
    const id = (await turns(work)).id;
    assert.deepEqual(await backs(), []);
    await http(`/api/documents/${work}/turns`, { action: 'drop', id, member: '검토' });
    await waitFor(async () => (await backs()).length === 1, '뺀 참가자 하나');
    assert.deepEqual(await backs(), [['다시 넣기', '다시 넣기: 검토']]);
    await both('60-하나-빠짐');
    await http(`/api/documents/${work}/turns`, { action: 'drop', id, member: '비용' });
    await waitFor(async () => (await backs()).length === 2, '뺀 참가자 둘');
    assert.deepEqual((await backs()).map(([label]) => label), ['다시 넣기: 검토', '다시 넣기: 비용']);
    await both('61-둘-빠짐');
    // 글쇠로 누른다. 버튼이 없어지고 초점은 띠에 있다
    await hostEval(`document.querySelector('[data-turn-back="검토"]').focus()`);
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
    await waitFor(async () => /토론에 다시 들어온 AI: 검토\(Claude Code\)\. 다음 차례부터 답합니다\./.test(await text('#turnBand')), '돌아온 줄');
    assert.equal(await hostEval('document.activeElement.id'), 'turnBand');
    assert.deepEqual([await backs(), (await turns(work)).members.map((m) => m.dropped), (await turns(work)).waiting], [[['다시 넣기', '다시 넣기: 비용']], [null, null, 'quiet'], ['보안']]);
    await both('62-돌아옴');
    // 늦게 그려진 띠에서 또 눌러도 화면의 말로 답한다
    await hostEval(`turnAction('back', { member: '검토' })`);
    await waitFor(async () => /그 AI 는 이미 토론에 들어 있습니다/.test(await hostEval('document.body.innerText')), '이미 들어 있음');
    // 창이 닫힌 채 돌아온 참가자는 차례가 없어도 붙여 넣을 글이 있다
    costWatch.abort();
    await cost.close();
    await click('[data-turn-back="비용"]');
    await waitFor(() => hostEval(`Boolean(document.querySelector('#turnBand [data-turn-take="비용"]'))`), '붙여 넣을 글');
    assert.match(await text('#turnBand'), /다시 들어온 AI: 검토\(Claude Code\), 비용\(Claude Code\)\. .*비용\(Claude Code\) 의 대화창이 닫힌 것 같습니다/);
    assert.equal(await valueOf('[data-turn-take="비용"]'), (await turns(work)).members[2].pasteLine);
    await both('63-닫힌-채-돌아옴');
    // 다음 차례를 받으면 그 줄은 없어지고 답을 받는다
    await say(security, work, { do: 'answer' });
    await waitFor(async () => (await turns(work)).control.holds, '진행 대화의 차례');
    await control('read_changes', { document: work });
    await say(control, work, { do: 'give', to: ['검토'] });
    await waitFor(async () => /답을 기다리는 AI: 검토/.test(await text('#turnBand')), '돌아온 참가자의 차례');
    assert.match(await text('#turnBand'), /다시 들어온 AI: 비용\(Claude Code\)\./);
    assert.doesNotMatch(await text('#turnBand'), /다시 들어온 AI: 검토/);
    await say(review, work, { do: 'answer' });
    assert.equal((await turns(work)).members[0].answers, 1);
    // 원격 사람에게는 버튼이 없고, 요청해도 거절된다
    await http(`/api/documents/${work}/turns`, { action: 'drop', id, member: '보안' });
    const phone = await http('/api/participants', { kind: 'human', name: '셋째 휴대폰' });
    assert.equal((await http(`/api/documents/${work}/participants`, { participant: phone.participant.id, allowed: true })).ok, true);
    await size(PHONE);
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${core.url}/#key=${phone.key}` });
    await waitFor(async () => /AI 토론/.test(await text('#turnBand')), '원격 사람의 띠', 20000);
    assert.deepEqual([await backs(), await hostEval('turnsNow.limited')], [[], true]);
    await shot('64-휴대폰');
    assert.equal((await http(`/api/documents/${work}/turns`, { action: 'back', id, member: '보안' }, phone.key)).ok, false);
    assert.equal((await turns(work)).members[1].dropped, 'quiet');
    // 이름이 길고 많이 빠진 띠와 영어 화면. 코어가 준 상태를 화면에서만 바꿔 그리고, 보는 동안 다시 읽지 않게 한다
    await size(WIDE);
    await home('en');
    await waitFor(async () => (await backs()).join() === 'Put back,Put back: 보안', '영어의 버튼');
    await hostEval(`(() => { refreshTurns = async () => {}; turnRun = null; const v = structuredClone(turnsNow); const [one] = v.members; v.members = [{ ...one, back: true }, ...['lead', 'lead', 'lead', 'silent', 'closed'].map((out, i) => ({ ...one, name: 'Role-with-a-very-long-name-to-wrap-' + i, dropped: 'quiet', out, left: i === 1 ? 0 : 2 }))]; turnsNow = v; renderTurnBand(); })()`);
    assert.equal((await backs()).length, 4, '남은 횟수가 없는 참가자에게는 없다');
    await both('65-많이-빠짐-영어');
    await home();
    await click('[data-turn="stop"]');
    await waitFor(async () => /멈췄습니다/.test(await text('#turnBand')), '멈춤');
    assert.deepEqual(await backs(), [], '끝난 토론에는 없다');
  });

  await step('도는 동안 [5회 더 하기] 를 누르면 횟수가 바로 바뀌고, AI 에게 말하라는 줄이 있으며, 진행 AI 가 늘리면 작은 글로 보인다', async () => {
    const PHONE = { ...NARROW, width: 390 };
    const made = await control('create_document', { title: '횟수 늘리기', plugin: 'aic.process-log' });
    const work = (await http(`/api/starts/${encodeURIComponent(made.start)}/choose`, { title: made.title })).start.document;
    for (const n of [1, 2]) await watch(work, n);
    const home = async (language = 'ko') => {
      await http('/api/settings/language', { language });
      await send('Page.navigate', { url: 'about:blank' });
      await send('Page.navigate', { url: `${core.url}/#key=${core.keys.human}` });
      await waitFor(() => hostEval(`document.getElementById('workTitle')?.textContent.length > 0`), '화면');
      await show(work, '횟수 늘리기');
    };
    const both = async (name) => {
      for (const [n, s] of [['넓은-창', WIDE], ['390', PHONE]]) {
        await size(s);
        await sleep(200);
        assert.equal(await fits(), true, `${name} 가 ${n} 에서 옆으로 넘치지 않는다`);
        await shot(`${name}-${n}`);
      }
      await size(WIDE);
      await sleep(200);
    };
    const has = (name) => hostEval(`Boolean(document.querySelector('#turnBand [data-turn="${name}"]'))`);
    await size(WIDE);
    await home();
    await say(control, work, { do: 'ask', topic: '무엇을 먼저 할지 정한다', after: 'new', words: ['무엇을 먼저 할까'], members: ['검토'], rounds: 3 });
    await say(review, work, { do: 'join', as: asOf((await turns(work)).members[0].pasteLine) }, []);
    await enabled('start');
    assert.match(await text('#turnDialog'), /고칠 것은 여기서 바꾸거나 진행을 맡은 "Claude Code" 대화창에 말하세요\. 예: "보안 역할도 넣어 줘"/);
    await both('70-시작-창');
    assert.deepEqual([await has('more'), await has('band-say')], [false, false]);
    await click('[data-turn="start"]');
    await waitFor(() => hostEval(`turnsNow?.state === 'running' && !turnUi.busy`), '시작');
    assert.match(await text('#turnBand'), /AI 토론 1\/3회 .*바라는 것이 있으면 언제든 진행을 맡은 "Claude Code" 대화창에 말하세요\. 예: "3회 더 해", "비용도 따져 봐", "이제 정리해" 5회 더 하기/);
    await both('71-도는-띠');
    await hostEval(`document.querySelector('[data-turn="more"]').focus()`);
    await click('[data-turn="more"]');
    await waitFor(async () => /1\/8회/.test(await text('#turnBand')), '늘린 횟수');
    assert.equal(await hostEval('document.activeElement.dataset.turn'), 'more', '초점은 버튼에 남는다');
    assert.deepEqual([(await turns(work)).rounds, await has('added')], [8, false]);
    // 마우스로 두 번 누르거나 Enter 를 누르고 있어도 한 번만 늘린다. 답은 두 번째 누르기 전에 온다
    await sleep(900);
    await hostEval(`document.querySelector('[data-turn="more"]').click()`);
    await waitFor(async () => /1\/13회/.test(await text('#turnBand')), '두 번 누르기의 첫째');
    await hostEval(`document.querySelector('[data-turn="more"]').click()`);
    await sleep(300);
    assert.equal((await turns(work)).rounds, 13);
    // 화면이 옛 횟수를 보인 채 누르면 늘리지 않고 화면의 말로 알린다
    await hostEval(`turnAction('more', { rounds: 5, from: 3 })`);
    await waitFor(async () => /그사이 횟수가 바뀌어 더하지 않았습니다/.test(await hostEval('document.body.innerText')), '바뀐 횟수');
    assert.equal((await turns(work)).rounds, 13);
    await say(control, work, { do: 'more', rounds: 2 }, []);
    await waitFor(async () => /1\/15회.*진행 AI 가 횟수를 2회 늘렸습니다/.test(await text('#turnBand')), 'AI 가 늘린 줄');
    await both('72-AI-가-늘림');
    // 원격 사람에게는 버튼도 줄도 없고, 요청해도 거절된다
    const id = (await turns(work)).id;
    const phone = await http('/api/participants', { kind: 'human', name: '넷째 휴대폰' });
    assert.equal((await http(`/api/documents/${work}/participants`, { participant: phone.participant.id, allowed: true })).ok, true);
    assert.equal((await http(`/api/documents/${work}/turns`, { action: 'more', id, rounds: 5, from: 15 }, phone.key)).ok, false);
    await size(PHONE);
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${core.url}/#key=${phone.key}` });
    await waitFor(async () => /AI 토론/.test(await text('#turnBand')), '원격 사람의 띠', 20000);
    assert.deepEqual([await has('more'), await has('band-say'), await has('added')], [false, false, false]);
    await size(WIDE);
    await home('en');
    await waitFor(async () => /5 more rounds/.test(await text('#turnBand')), '영어');
    assert.doesNotMatch((await text('#turnBand')).replaceAll('검토', ''), /[가-힣]/);
    await both('73-영어');
    // 더하면 100회를 넘을 때는 버튼이 없다
    for (let i = 0; i < 8; i += 1) await say(control, work, { do: 'more', rounds: 10 }, []);
    await say(control, work, { do: 'more', rounds: 1 }, []);
    await waitFor(async () => /1\/96/.test(await text('#turnBand')), '96회');
    assert.deepEqual([await has('more'), await has('band-say')], [false, true]);
    await home();
    await click('[data-turn="stop"]');
    await waitFor(async () => /멈췄습니다/.test(await text('#turnBand')), '멈춤');
    assert.deepEqual([await has('more'), await has('band-say'), await has('added')], [false, false, false], '끝난 토론에는 없다');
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
