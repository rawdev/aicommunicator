// 여러 AI 대화와 사람의 협업을 한 흐름으로 본다(turn-taking.md, questions.md, cursor.md 6절 8번). npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/cooperation.check.mjs
// 임시 데이터 폴더와 포트 0 의 실제 코어, 실제 AI Discussion, 대화마다 실제 aic watch 프로세스를 쓴다. AI 대화 셋은 흉내(MCP 연결)이고 실제 Claude 와
// Codex 는 부르지 않는다. watch 가 끝나면(깨어나면) 그 글에 적힌 명령대로 곧바로 다시 켜고, 누가 언제 깨어났는지를 모두 적어 끝에 낸다. 사람이 하는 일은
// 화면을 눌러 한다. 앞의 일이 뒤의 바탕이라 하나가 실패하면 멈춘다. 2분 반쯤 걸린다. Edge 나 Chrome 이 필요하다. 다른 곳에 있으면 AIC_BROWSER 에 경로를
// 적는다. 화면 사진은 AIC_SHOTS 폴더에 남긴다.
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-cooperation-check-'));
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(shots, { recursive: true });
const data = path.join(tmp, 'data');
// 처음부터 켜져 있는 커서 넘기기를 끈 AIC 에서 본다(cursor.md 6절 8번)
fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'data', 'settings.json'), '{"cursorToAi":false}');
const core = await startCore({
  port: 0,
  data,
  language: 'ko',
  pluginDirs: [path.join(root, 'packages')],
  watchCommand: 'aic-test watch',
  aiConnection: newAiConnection(),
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
async function waitFor(fn, what, ms = 30000) {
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
async function place(selector) {
  await waitFor(() => hostEval(`document.querySelector(${JSON.stringify(selector)})?.getClientRects().length > 0`), selector);
  await hostEval(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'nearest' })`);
  return hostEval(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
}
const mouse = (type, p) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
async function click(selector) {
  const p = await place(selector);
  await mouse('mousePressed', p);
  await mouse('mouseReleased', p);
}
const text = (selector) => hostEval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e && e.getClientRects().length ? e.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`);
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `cooperation-${name}.png`), Buffer.from(r.data, 'base64'));
}
/** 앞의 일이 실패하면 뒤는 뜻이 없으므로 멈춘다. */
async function step(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`통과  ${name}`);
  } catch (e) {
    console.log(`실패  ${name}: ${e.message}`);
    await shot(`실패-${name.slice(0, 2).trim()}`).catch(() => {});
    throw new Error('앞의 것이 실패해 멈춘다');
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
const NAMES = { 1: '진행', 2: '검토', 3: '숫자' };
const began = Date.now();
const wakes = []; // 깨어난 차례대로 { n, kind, at, line }
const running = new Map(); // 대화의 번호마다 지금 도는 watch 프로세스
let closing = false;
/**
 * 그 대화의 실제 aic watch 프로세스. 끝나면 깨어난 것이라 적고, AI 가 하듯 그 글에 적힌 명령으로 다시 켠다. 주소와 키와 데이터 폴더를 주어 이 컴퓨터의
 * AIC 를 읽지 않는다.
 */
function watch(n, args) {
  const child = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'packages/cli/src/aic.ts'), 'watch', '--data', data, ...args], {
    cwd: root, env: { ...process.env, AIC_URL: core.url, AIC_KEY: core.keys.ai }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  running.set(n, child);
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  child.on('close', (code) => {
    if (running.get(n) === child) running.delete(n);
    if (closing) return;
    const kind = code !== 0 ? `오류 ${code}` : /it is your turn/.test(out) ? '차례' : /question box/.test(out) ? '질문' : /created a new work/.test(out) ? '시작' : '모름';
    wakes.push({ n, kind, at: Date.now(), line: out.trim() });
    const document = /--document (\S+?)[.\s]/.exec(`${out} `)?.[1];
    if (code !== 0 || !document) return;
    const seen = /--seen-turn (\S+)/.exec(out)?.[1];
    watch(n, ['--chat', uuid(n), '--document', document, ...(seen ? ['--seen-turn', seen] : [])]);
  });
}
/** mark 뒤에 깨어난 것. "검토 차례" 처럼 적는다. */
const since = (mark) => wakes.slice(mark).map((w) => `${NAMES[w.n]} ${w.kind}`);
/** 세 대화의 watch 가 모두 이 작업에 붙어 있다. 붙어 있지 않으면 깨지 않은 것이 아무 뜻이 없다. */
const attached = (doc) => waitFor(async () => running.size === 3 && (await http(`/api/documents/${doc}/activity`)).ai.some((v) => v.wakes?.plain === 3), '세 watch 가 붙음', 60000);
/** 기다린 대화가 모두 깨어난 뒤, 세 watch 가 다시 붙고 ms 동안 더 깨어나는 대화가 없는지 본다. */
async function woke(doc, mark, expected, ms = 4000) {
  await waitFor(() => wakes.length >= mark + expected.length, `깨어남: ${expected.join(', ')}. 지금까지 ${since(mark).join(', ') || '없음'}`, 60000);
  await attached(doc);
  await sleep(ms);
  assert.deepEqual(since(mark).sort(), [...expected].sort());
}

let seq = 0;
const latest = async (doc) => (await http(`/api/documents/${doc}/instances`)).latest;
const turns = async (doc) => (await http(`/api/documents/${doc}/turns`)).turns;
const questions = async (doc) => (await http(`/api/documents/${doc}/questions`)).questions;
const said = (r) => (typeof r === 'string' ? r : JSON.stringify(r));
/** 깨어난 AI 가 하는 읽기. 글과, 거기에 적힌 기준을 준다. */
async function read(who, doc) {
  const changes = said(await who('read_changes', { document: doc }));
  const concept = said(await who('read_concept', { document: doc, instance: 'p1' }));
  const base = /(?:base|revision)\D{0,20}\b(h\d+)\b/i.exec(concept)?.[1];
  assert.equal(base, await latest(doc), concept.slice(0, 300));
  return { text: `${changes}\n${concept}`, base };
}
const apply = (who, doc, base, steps, turn) => who('apply_operation', { document: doc, instance: 'p1', request_id: `c-${(seq += 1)}`, base_revision: base, steps, ...(turn ? { turn } : {}) });
/** 질문은 화면(instance) 없이 따로 보낸다. */
const askPerson = (who, doc, base, input) => who('apply_operation', { document: doc, request_id: `c-${(seq += 1)}`, base_revision: base, steps: [{ op: 'core.question.add', input }] });
const good = (r) => (assert.equal(r.ok, true, JSON.stringify(r)), r);
const say = (topic, words, opinions) => ({ op: 'topic.say', input: { topic, text: words, ...(opinions ? { opinions } : {}) } });
const summary = (topic, s) => ({ op: 'summary.set', input: { topic, ...s } });

const inFrame = (expression) => hostEval(expression, frame);
/** 플러그인 화면의 요소를 실제로 누른다. */
async function press(find) {
  const p = await waitFor(() => inFrame(`(() => { const e = ${find}; if (!e || !e.getClientRects().length) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`), find);
  const at = await hostEval(`(() => { const r = document.getElementById('view').getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
  await mouse('mousePressed', { x: at.x + p.x, y: at.y + p.y });
  await mouse('mouseReleased', { x: at.x + p.x, y: at.y + p.y });
}
const screen = () => inFrame(`document.body.innerText.replace(/\\s+/g, ' ')`);
const OPINION = `document.querySelector('.opinion textarea')`;
const SEND = `[...document.querySelectorAll('.opinion button')].find((b) => b.textContent === '보내기')`;
const button = () => hostEval(`document.getElementById('sideQuestion').innerText.trim()`);
const band = () => text('#turnBand');

try {
  const port = await waitFor(() => fs.existsSync(path.join(profile, 'DevToolsActivePort')) && fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0], '브라우저');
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
  // 복사한 글을 시험이 읽는다. 화면이 부르는 것은 그대로 navigator.clipboard.writeText 다
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (x) => { window.__copied = x; } } });` });
  await send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await http('/api/settings/language', { language: 'ko' });
  await send('Page.navigate', { url: `${core.url}/#key=${core.keys.human}` });

  const chats = {};
  for (const n of [1, 2, 3]) chats[n] = await chat('claude-code', { 'x-aic-chat': uuid(n) });
  let doc = '';
  let topic = '';
  /** 화면에서 이름마다 한 줄을 복사해 그 대화에 넣는다. 처음 들어올 때는 답에 적힌 명령으로 watch 를 켠다. */
  const joinAll = async () => {
    for (const n of [2, 3]) {
      await click(`[data-turn-paste="${NAMES[n]}"]`);
      const line = await waitFor(async () => { const x = await hostEval('window.__copied'); return x?.includes(`${NAMES[n]}-`) && x; }, '복사');
      await chats[n]('start_work', { client: 'claude-code' });
      const joined = good(await apply(chats[n], doc, await latest(doc), [], { do: 'join', as: /as:"([^"]+)"/.exec(line)[1] }));
      // 창이 다시 그려진 뒤에 다음 [복사] 를 누른다
      await waitFor(() => hostEval(`document.querySelector('[data-turn-row="${NAMES[n]}"]').dataset.state !== 'missing'`), '들어온 것이 보임');
      if (running.has(n)) continue;
      assert.match(joined.turn.note, new RegExp(`watch --chat ${uuid(n)} --document ${doc}`));
      watch(n, ['--chat', uuid(n), '--document', doc]);
    }
  };
  const start = async () => {
    await waitFor(() => hostEval(`document.querySelector('[data-turn="start"]')?.disabled === false`), '모두 준비됨', 60000);
    await attached(doc);
    await sleep(500);
  };

  await step('1. 진행 대화가 작업을 만들고 토론을 요청한다. 사람이 화면에서 작업을 확인하고 한 줄씩 복사해 둘을 들이고 횟수를 고쳐 [시작] 을 누른다', async () => {
    const work = await chats[1]('start_work', { client: 'claude-code' });
    assert.match(said(work), new RegExp(`aic-test watch --chat ${uuid(1)}`));
    await chats[1]('create_document', { title: '모바일 앱 검토', plugin: 'aic.chat-summary' });
    watch(1, ['--chat', uuid(1)]);
    await click('[data-start-go]');
    await waitFor(() => since(0).join() === '진행 시작', '만든 작업으로 깨어남', 60000);
    doc = /--document (\S+?)[.\s]/.exec(wakes[0].line)[1];
    await waitFor(() => frame && inFrame(`document.body.innerText.includes('아직')`), '플러그인 화면');
    const asked = good(await apply(chats[1], doc, await latest(doc), [
      { op: 'topic.add', as: '$t', input: { title: '올해 모바일 앱을 만들까' } },
      say('$t', '방문 100번 가운데 60번쯤이 휴대폰이고, 대부분 가입 화면에서 나갑니다. 제 첫 생각은 가입과 주문만 되는 작은 앱입니다.'),
      summary('$t', { conclusion: '아직 결론이 없습니다.', open: ['가입 화면에서 나가는 문제에 앱이 맞는 답인지'], views: [{ who: 'Claude Code', view: '작은 앱이면 가입과 주문이 쉬워질 수 있습니다.' }] }),
    ], { do: 'ask', topic: '올해 모바일 앱을 만들까', after: 'new', words: ['처음 말씀'], members: ['검토', '숫자'], to: ['숫자'], rounds: 3 }));
    topic = asked.ids.$t;
    await waitFor(() => text('#turnDialog'), '확인 창');
    await joinAll();
    await hostEval(`(() => { const s = document.querySelector('[data-turn="rounds"]'); s.value = '4'; s.dispatchEvent(new Event('change')); })()`);
    await start();
    await shot('01-시작하기-전');
    const mark = wakes.length;
    assert.deepEqual(since(1), [], '시작하기 전에는 아무도 깨우지 않는다');
    await click('[data-turn="start"]');
    await waitFor(async () => (await turns(doc)).state === 'running', '시작');
    assert.equal((await turns(doc)).rounds, 4);
    await woke(doc, mark, ['숫자 차례']);
    assert.match(await band(), /^AI 토론 1\/4회 답을 기다리는 AI: 숫자\(Claude Code\) 토론을 시작했습니다\. 참가자들이 먼저 답하고, 모두 답하면 진행하는 대화가 이어받습니다\. 몇 분 걸릴 수 있으니 그대로 두어도 됩니다\. 처음 말씀 보기 멈추기$/);
    await shot('02-시작한-뒤');
  });

  await step('2. 답하면 진행 대화만, 검토에게 넘기면 검토만 깨어난다', async () => {
    let mark = wakes.length;
    let r = await read(chats[3], doc);
    assert.ok(r.text.includes('가입 화면에서 나갑니다'));
    good(await apply(chats[3], doc, r.base, [say(topic, '세 달이면 끝낸 주문이 2포인트 바뀐 것을 알아볼 수 있습니다. 한 달로는 모자랍니다.')], { do: 'answer' }));
    await woke(doc, mark, ['진행 차례']);
    mark = wakes.length;
    r = await read(chats[1], doc);
    assert.ok(r.text.includes('세 달이면'));
    good(await apply(chats[1], doc, r.base, [say(topic, '검토는 가입 화면을 고치는 것과 앱을 견주어 말해 주세요.'), summary(topic, { conclusion: '재는 기간은 세 달입니다. 무엇을 먼저 할지는 정하지 않았습니다.', agreed: ['세 달 동안 잰다'], open: ['앱과 가입 화면 가운데 무엇이 먼저인지'] })], { do: 'give', to: ['검토'] }));
    await woke(doc, mark, ['검토 차례']);
  });

  let old = '';
  await step('3. 검토가 답하기 전에 사람에게 묻는다. 토론은 멈추지 않고 띠와 [질문] 에 수가 보인다', async () => {
    let mark = wakes.length;
    const r = await read(chats[2], doc);
    const asked = good(await askPerson(chats[2], doc, r.base, { text: '가입 화면을 고칠 사람이 이번 달에 있나요?', assumed: '한 명이 두 주 동안 할 수 있는 것으로 쓴다', options: ['있다', '없다'] }));
    assert.equal(asked.revision, r.base, '물어도 기준은 그대로다');
    await waitFor(async () => (await button()) === '1', '[질문] 의 수');
    await waitFor(async () => /답을 기다리는 AI: 검토\(Claude Code\) (?:토론을 시작했습니다\. 참가자들이 먼저 답하고, 모두 답하면 진행하는 대화가 이어받습니다\. 몇 분 걸릴 수 있으니 그대로 두어도 됩니다\. )?질문 1개 처음 말씀 보기 멈추기$/.test(await band()), '띠의 [질문 1개]');
    assert.deepEqual([(await turns(doc)).state, (await turns(doc)).waiting], ['running', ['검토']]);
    await sleep(500);
    await shot('03-질문의-수');
    await woke(doc, mark, []);
    good(await apply(chats[2], doc, r.base, [say(topic, '가입 화면의 칸이 열한 개인데 주문에 필요한 것은 네 개입니다. 가입 화면부터 고치는 것이 낫습니다. 고칠 사람은 있다고 보고 썼습니다.')], { do: 'answer' }));
    await woke(doc, mark, ['진행 차례']);
    old = (await read(chats[1], doc)).base;
  });

  await step('4. 사람이 의견 칸에 쓴다. 진행 대화의 옛 기준은 코어가, 의견을 적지 않은 글은 플러그인이 거절하고, 적으면 둘 다 깨어난다', async () => {
    const mark = wakes.length;
    await press(OPINION);
    await send('Input.insertText', { text: '올해는 앱에 쓸 예산이 없습니다.' });
    await press(SEND);
    await waitFor(async () => (await inFrame(`${OPINION}.value`)) === '' && (await screen()).includes('요약에 아직 없는 의견'), '의견이 저장됨');
    await sleep(500);
    await shot('04-사람의-의견');
    await woke(doc, mark, [], 3000);
    const give = (base, opinions) => apply(chats[1], doc, base, [
      say(topic, '확인할 결론입니다. 1. 올해는 앱을 만들지 않는다. 2. 가입 화면의 칸을 네 개로 줄인다. 3. 세 달 동안 잰다.', opinions),
      summary(topic, { conclusion: '올해는 앱을 만들지 않고 가입 화면을 먼저 고칩니다.', agreed: ['올해는 앱을 만들지 않는다', '가입 화면의 칸을 네 개로 줄인다', '세 달 동안 잰다'], ...(opinions ? { opinions } : {}) }),
    ], { do: 'give', to: ['검토', '숫자'] });
    const stale = await give(old);
    assert.deepEqual([stale.ok, stale.reason], [false, 'person_wrote_after_base'], JSON.stringify(stale));
    const r = await read(chats[1], doc);
    assert.ok(r.text.includes('예산이 없습니다'));
    const blind = await give(r.base);
    assert.equal(blind.ok, false);
    assert.match(blind.summary, /예산이 없습니다/);
    const opinions = JSON.parse(/opinions: (\[[^\]]+\])/.exec(blind.summary)[1]);
    assert.deepEqual([since(mark), (await turns(doc)).state, (await turns(doc)).waiting], [[], 'running', []], '거절은 차례를 옮기지 않는다');
    good(await give(r.base, opinions));
    await woke(doc, mark, ['검토 차례', '숫자 차례']);
    assert.doesNotMatch(await screen(), /요약에 아직 없는 의견/);
  });

  await step('5. 사람이 질문 탭에서 답한다. 토론 중이라 아무도 깨우지 않고, 물은 검토의 다음 도구 답에 실린다', async () => {
    const mark = wakes.length;
    await click('[data-turn="questions"]');
    await click('[data-question-option="ask1 1"]');
    await waitFor(async () => (await hostEval(`document.querySelector('[data-question-text="ask1"]').value`)) === '없다', '고른 것');
    await send('Input.insertText', { text: '. 다음 달부터 한 명이 할 수 있다' });
    await shot('05-질문에-답하기');
    await click('[data-question-send="ask1"]');
    await waitFor(async () => (await text('#questionSaid')) === '답을 보냈습니다. 다음 차례에 읽습니다', '보낸 뒤의 글');
    await waitFor(async () => (await button()) === '', '수가 없어짐');
    await sleep(500);
    await shot('06-답한-뒤');
    await woke(doc, mark, [], 13000);
    // 차례를 쥔 참가자의 read_changes 는 토론의 화면 전체를 싣고, 그 안의 질문 칸에는 새 답도 있다(turn-taking.md 5절). 그 참가자에게 온 답으로 전하지는 않는다
    const other = said(await chats[3]('read_changes', { document: doc }));
    assert.ok(!other.includes('New in the question box'), `묻지 않은 참가자에게는 전하지 않는다: ${other.slice(0, 800)}`);
    assert.ok(other.includes('The conversation that asked, or the one that leads its discussion, applies the answer'), '물은 대화가 반영한다고 적는다');
    const got = said(await chats[2]('read_changes', { document: doc }));
    assert.ok(got.includes('없다. 다음 달부터 한 명이 할 수 있다') && got.includes('New in the question box'), got.slice(0, 800));
  });

  await step('6. 모두 동의하고 끝낸다. 띠와 요약에 끝난 것이 보이고 그 뒤 아무도 깨어나지 않는다', async () => {
    let mark = wakes.length;
    let r = await read(chats[2], doc);
    good(await apply(chats[2], doc, r.base, [say(topic, '동의합니다. 다음 달부터 고칠 수 있다는 답도 이 결론과 맞습니다.')], { do: 'answer', agree: true }));
    await woke(doc, mark, [], 2000);
    r = await read(chats[3], doc);
    good(await apply(chats[3], doc, r.base, [say(topic, '동의합니다.')], { do: 'answer', agree: true }));
    await woke(doc, mark, ['진행 차례']);
    mark = wakes.length;
    r = await read(chats[1], doc);
    assert.ok(r.text.includes('다음 달부터 한 명이 할 수 있다'), '진행 대화도 답을 받는다');
    const end = good(await apply(chats[1], doc, r.base, [say(topic, '셋이 세 가지에 합의했습니다. 가입 화면은 다음 달부터 고칩니다.'), summary(topic, { conclusion: '올해는 앱을 만들지 않습니다. 가입 화면을 다음 달부터 고치고 세 달 동안 잽니다.', agreed: ['올해는 앱을 만들지 않는다', '가입 화면의 칸을 네 개로 줄인다', '세 달 동안 잰다'], views: [{ who: '검토', view: '가입 화면이 먼저입니다.' }, { who: '숫자', view: '세 달이면 알아볼 수 있습니다.' }] })], { do: 'finish', result: { answer: '결론' } }));
    assert.equal(end.turn.reason, 'agreed', JSON.stringify(end.turn));
    await waitFor(async () => /모두 합의하고 끝났습니다/.test(await band()), '띠');
    await waitFor(async () => (await screen()).includes('가입 화면을 다음 달부터 고치고'), '요약');
    await click('#sideQuestion');
    await press(`document.querySelector('button.fold')`);
    await sleep(500);
    assert.ok((await screen()).includes('끝냄. 답한 AI 가 모두 이 AI 의 바로 앞 글에 동의함'), '맺는 글의 표시');
    await shot('07-끝');
    await woke(doc, mark, [], 15000);
  });

  await step('7. 토론 밖에서 진행 대화가 묻고 사람이 답하면 약 10초 뒤 그 대화만 한 번 깨어난다', async () => {
    const mark = wakes.length;
    good(await askPerson(chats[1], doc, (await read(chats[1], doc)).base, { text: '이 결론을 회의 자료로도 만들까요?', assumed: '만들지 않는다' }));
    await waitFor(async () => (await button()) === '1', '수');
    await click('#sideQuestion');
    await click('[data-question-text="ask2"]');
    await send('Input.insertText', { text: '한 쪽짜리로 만들어 주세요' });
    await click('[data-question-send="ask2"]');
    await waitFor(async () => /^답을 보냈습니다\. Claude Code 가 곧 읽습니다$/.test(await text('#questionSaid')), '보낸 뒤의 글');
    const at = Date.parse((await questions(doc)).find((q) => q.id === 'ask2').answers[0].at ?? '') || Date.now();
    await sleep(500);
    await shot('08-토론-밖의-답');
    await woke(doc, mark, ['진행 질문'], 0);
    const took = (wakes[mark].at - at) / 1000;
    console.log(`      답한 뒤 ${took.toFixed(1)}초에 깨어났다`);
    assert.ok(took > 8 && took < 25, `${took}초`);
    // 이 컴퓨터의 사람이 쓴 말은 id 와 함께 싣고, AI 가 쓴 질문의 글은 싣지 않는다(questions.md 4절)
    assert.ok(wakes[mark].line.includes('ask2') && wakes[mark].line.includes('한 쪽짜리로 만들어 주세요'), wakes[mark].line);
    assert.ok(!wakes[mark].line.includes('회의 자료') && !wakes[mark].line.includes('만들지 않는다'), '깨우는 글에 AI 가 쓴 질문과 가정이 없다');
    // 다시 켠 watch 가 아직 읽지 않은 같은 답으로 또 끝나지 않는다
    await woke(doc, mark, ['진행 질문'], 13000);
    assert.ok(said(await chats[1]('read_changes', { document: doc })).includes('한 쪽짜리로 만들어 주세요'));
    assert.ok(!said(await chats[1]('read_changes', { document: doc })).includes('한 쪽짜리로 만들어 주세요'), '한 번만 싣는다');
    await click('#sideQuestion');
  });

  await step('8. 새 토론을 도는 중에 [멈추기] 를 누르면 늦은 답은 거절되고 더 깨우지 않는다', async () => {
    let mark = wakes.length;
    const asked = good(await apply(chats[1], doc, (await read(chats[1], doc)).base, [{ op: 'topic.add', as: '$t', input: { title: '알림을 어떻게 보낼까' } }, say('$t', '모바일 웹의 알림으로 충분한지 말해 주세요.'), summary('$t', { conclusion: '아직 결론이 없습니다.' })], { do: 'ask', topic: '알림을 어떻게 보낼까', after: 'new', words: ['처음 말씀'], members: ['검토', '숫자'], rounds: 2 }));
    await waitFor(() => text('#turnDialog'), '확인 창');
    // 앞 토론의 대화가 같은 역할에 이미 들어 있다
    await start();
    await click('[data-turn="start"]');
    await woke(doc, mark, ['검토 차례', '숫자 차례']);
    mark = wakes.length;
    const r = await read(chats[2], doc);
    good(await apply(chats[2], doc, r.base, [say(asked.ids.$t, '충분합니다.')], { do: 'answer' }));
    const late = (await read(chats[3], doc)).base;
    await sleep(500);
    await click('[data-turn="stop"]');
    await waitFor(async () => /멈췄습니다\. 더 깨우지 않습니다/.test(await band()), '멈춤');
    await sleep(300);
    await shot('09-멈춘-뒤');
    const refused = await apply(chats[3], doc, late, [say(asked.ids.$t, '저도 그렇게 봅니다.')], { do: 'answer' });
    assert.deepEqual([refused.ok, refused.reason], [false, 'turn_ended'], JSON.stringify(refused));
    await woke(doc, mark, [], 15000);
  });

  await step('9. 커서 넘기기를 켜면, 사람이 커서를 쥐고 의견을 쓰는 중에 AI 가 요약을 고쳐도 글이 남고 저장된다', async () => {
    const mark = wakes.length;
    const box = '[data-cursor-setting] input';
    await click('#settingsOpen');
    await click(box);
    await waitFor(async () => (await http('/api/settings')).cursorToAi === true, '켜짐');
    await shot('10-커서-설정');
    await hostEval('closeSettings()');
    await click('#cursorBtn');
    await waitFor(async () => (await http(`/api/documents/${doc}/instances`)).cursor?.holder === 'human' && (await text('#cursorNote')) !== '', '사람이 쥠');
    await sleep(600);
    // 새 주제가 위에 있다. AI 가 요약을 고칠 것은 처음 주제다
    const field = `document.querySelector('.opinion textarea[data-field="${topic}"]')`;
    await inFrame('window.__same = true');
    await press(field);
    await send('Input.insertText', { text: '회의 자료에는 숫자도 ' });
    const r = await read(chats[1], doc);
    good(await apply(chats[1], doc, r.base, [summary(topic, { conclusion: '올해는 앱을 만들지 않습니다. 이 결론을 한 쪽짜리 회의 자료로도 만듭니다.', agreed: ['올해는 앱을 만들지 않는다', '한 쪽짜리 회의 자료를 만든다'] })]));
    await waitFor(async () => (await screen()).includes('한 쪽짜리 회의 자료로도 만듭니다'), 'AI 가 고친 요약');
    assert.deepEqual(await inFrame(`[window.__same === true, ${field}.value]`), [true, '회의 자료에는 숫자도 ']);
    await sleep(500);
    await shot('11-쓰는-중에-AI-가-고침');
    await send('Input.insertText', { text: '넣어 주세요' });
    assert.equal(await inFrame(`${field}.value`), '회의 자료에는 숫자도 넣어 주세요', '초점도 그대로여서 이어 쓴다');
    await chats[1]('read_changes', { document: doc, done: true });
    await waitFor(async () => (await http(`/api/documents/${doc}/instances`)).cursor?.holder !== 'ai', 'AI 가 돌려줌');
    await sleep(800);
    await press(`${field}.closest('.opinion').querySelector('button')`);
    await waitFor(async () => (await inFrame(`${field}.value`)) === '' && (await screen()).includes('회의 자료에는 숫자도 넣어 주세요'), '의견이 저장됨');
    await sleep(500);
    await shot('12-저장한-뒤');
    await woke(doc, mark, [], 3000);
  });

  await step('화면에 스크립트 오류가 없다', async () => assert.deepEqual(problems, []));
} catch (e) {
  exitCode = 1;
  console.log(`중단: ${e.stack ?? e.message}`);
} finally {
  console.log('\n깨어난 차례');
  for (const w of wakes) console.log(`  ${((w.at - began) / 1000).toFixed(1).padStart(6)}초  ${NAMES[w.n]}  ${w.kind}${/^(차례|시작|질문)$/.test(w.kind) ? '' : `: ${w.line.slice(0, 300)}`}`);
  console.log(`\n${passed} 통과. 화면 사진: ${shots}`);
  closing = true;
  for (const child of running.values()) child.kill();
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
