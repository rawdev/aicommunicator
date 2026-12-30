// 함께 작업(joint-work.md)의 확인 창과 띠를 실제 브라우저로 보고 찍는다. npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/joint-work.check.mjs
// 임시 데이터 폴더와 포트 0 으로 코어를 이 프로세스에 켜고, 화면이 읽는 GET /turns 의 답만 지어낸 TurnsView 로 바꿔 끼운다. 그래서 코어의 차례와
// 상관없이 모양마다 볼 수 있다. AI 의 차례를 실제로 지나는 것은 tests/e2e/joint-work.test.ts 가 본다. 화면 사진은 AIC_SHOTS 폴더에 남긴다.
// Edge 나 Chrome 이 필요하다(AIC_BROWSER).
import '../test-env.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startCore } from '../../packages/core/src/start.ts';

process.env.AIC_NO_BROWSER = '1';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find((p) => fs.existsSync(p));
if (!browserPath) {
  console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다');
  process.exit(2);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-joint-check-'));
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(shots, { recursive: true });
const core = await startCore({ port: 0, data: path.join(tmp, 'data'), language: 'ko', pluginDirs: [path.join(root, 'packages')], openScreen: () => true, log: () => {}, error: () => {} });
const profile = path.join(tmp, 'profile');
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore' });

let exitCode = 0;
let passed = 0;
let ws = null;
let id = 0;
const waiting = new Map();
const problems = [];
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const i = ++id;
  waiting.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
  ws.send(JSON.stringify({ id: i, method, params }));
});
async function waitFor(fn, what, ms = 20000) {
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
const text = (selector) => hostEval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e && e.getClientRects().length ? e.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`);
const fits = () => hostEval(`document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#turnBand *, #turnDialog *, #talkDialog *')].every((e) => { const r = e.getBoundingClientRect(); return !r.width || (r.right <= innerWidth + 1 && e.scrollWidth <= e.clientWidth + 1 || e.tagName === 'SELECT' || getComputedStyle(e).display === 'inline'); }) && (() => { const b = document.querySelector('#turnDialog .box'); return b.scrollWidth <= b.clientWidth; })()`);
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
  }
}

// ---- 지어낸 요청과 토론 ----
const party = (name, app, o = {}) => ({ name, app, wakeable: true, note: null, holds: false, quietSince: null, cursor: false, ...o });
const member = (name, app, o = {}) => ({ ...party(name, app), joined: true, joinedBy: 'line', answers: 0, left: 5, agreed: null, dropped: null, pasteLine: `line for ${name}`, ...o });
const members = (a = {}, b = {}) => [member('구현', 'Claude Code', a), member('검토', 'Codex', b)];
const job = (words) => ({ job: { text: words, by: 'ai' } });
const FOLDER = 'F:/work/shop';
const LONG = `F:/work/${'아주-긴-폴더-이름-that-has-no-space/'.repeat(6)}shop<b>x</b>`;
const COMMANDS = ['npm test', 'npm run typecheck'];
let made = 0;
const view = (o = {}, make = {}) => ({
  id: `turn-${(made += 1)}`, state: 'waiting', topic: '가입 화면의 칸을 네 개로 줄이고 검사를 고친다', screen: null, openedBy: 'ai', rounds: 5, round: 0, reason: null,
  at: { asked: '2026-12-25T09:50:00Z', started: null, ended: null },
  control: party('Claude Code', 'Claude Code'), members: members(job('가입 화면을 고친다'), job('고친 것을 읽고 검사를 돌린다')), waiting: [], startable: true, talk: null, changes: 0, seen: `seen-${made}`, first: ['구현'],
  quiet: { note: 600_000, out: 43_200_000 },
  ...(make === null ? {} : { make: { folder: FOLDER, git: true, commands: COMMANDS, change: 0, checked: false, task: null, ...make } }),
  ...o,
});
const running = (o = {}, make = {}) => view({ state: 'running', round: 2, members: members(), ...o }, make);
const since = (minutes) => new Date(Date.now() - minutes * 60_000 - 5000).toISOString();
const show = async (v) => {
  await hostEval(`window.__turns = ${JSON.stringify(v)}; refreshTurns(true)`);
  await sleep(150);
};
/** 넓은 창과 휴대폰의 폭, 밝은 화면과 어두운 화면에서 찍는다. 어디에서도 옆으로 넘치지 않는다. */
async function shot(name) {
  for (const [where, s] of [['wide', WIDE], ['phone', NARROW]]) {
    await size(s);
    for (const theme of ['light', 'dark']) {
      await scheme(theme);
      await sleep(150);
      assert.equal(await fits(), true, `${name} ${where} 에서 넘친다`);
      fs.writeFileSync(path.join(shots, `${name}-${where}-${theme}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    }
  }
  await size(WIDE);
  await scheme('light');
}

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
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    if (window !== top) return;
    const real = window.fetch;
    window.__turns = null;
    window.__talks = [];
    window.__posts = [];
    window.fetch = async (url, init) => {
      if (!/\\/api\\/documents\\/[^/]+\\/turns(\\?talks=1)?$/.test(String(url))) return real(url, init);
      if (init?.method === 'POST') window.__posts.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, limited: window.__limited === true, turns: window.__turns, talks: window.__talks, unrecorded: false }), { headers: { 'content-type': 'application/json' } });
    };
  })()` });
  await size(WIDE);
  await scheme('light');
  const human = { authorization: `Bearer ${core.keys.human}`, 'content-type': 'application/json' };
  const doc = await (await fetch(`${core.url}/api/documents`, { method: 'POST', headers: human, body: JSON.stringify({ title: '가입 화면', plugin: 'aic.discussion' }) })).json();
  assert.ok(doc.documentId, JSON.stringify(doc));
  const open = async (language) => {
    await fetch(`${core.url}/api/settings/language`, { method: 'POST', headers: human, body: JSON.stringify({ language }) });
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${core.url}/?doc=${doc.documentId}#key=${core.keys.human}` });
    await waitFor(() => hostEval(`document.getElementById('workTitle')?.textContent === '가입 화면' && !document.getElementById('view').hidden`), '작업이 열림');
    await sleep(700);
  };
  await open('ko');

  await step('폴더와 명령이 있는 요청: 작업 칸이 주제 바로 아래에 있고 [시작] 이 make: true 를 보낸다', async () => {
    await show(view());
    assert.equal(await text('#turnTitle'), 'AI 공동 작업 시작하기');
    assert.equal(await hostEval(`document.querySelector('[data-turn-part="topic"]').nextElementSibling.dataset.turnPart`), 'work');
    assert.match(await text('[data-turn-part="work"]'), /이 폴더의 파일을 고칩니다: F:\/work\/shop .*실행할 명령 npm test npm run typecheck git 이 있는 폴더라서/);
    await shot('01-request-folder');
    await waitFor(() => hostEval(`document.querySelector('[data-turn="start"]').disabled === false`), '[시작]');
    await hostEval(`document.querySelector('[data-turn="start"]').click()`);
    assert.equal((await waitFor(() => hostEval('window.__posts.at(-1)'), '보낸 것')).make, true);
  });
  await step('긴 폴더와 명령, git 없는 폴더: 줄이 바뀌고 창이 넓어지지 않으며 글자로만 보인다', async () => {
    await show(view({}, { folder: LONG, git: false, commands: [`npm run ${'very-long-name-'.repeat(12)}end`, 'npm test', 'npm run typecheck', 'npm run lint', 'npm run build'] }));
    assert.match(await text('[data-turn="work-folder"]'), /shop<b>x<\/b>$/);
    await shot('02-request-long-no-git');
  });
  await step('화면만 고치는 요청', async () => {
    await show(view({}, { folder: undefined, git: undefined, commands: undefined }));
    assert.equal(await text('[data-turn-part="work"]'), '작업 이 작업의 화면만 고칩니다. 파일은 고치지 않습니다.');
    await shot('03-request-screens-only');
  });
  await step('토론의 요청에는 작업 칸이 없다', async () => {
    await show(view({}, null));
    assert.equal(await text('#turnTitle'), 'AI 토론 시작하기');
    assert.equal(await text('[data-turn-part="work"]'), '');
    await shot('04-request-discussion');
  });
  for (const [name, v, says, yellow = false] of [
    ['05-running-make', () => running({ round: 1, waiting: ['구현'], members: members({ holds: true, quietSince: since(3) }) }, { task: 'make' }), /고치는 AI: 구현\(Claude Code\) 작업을 시작했습니다\. 몇 분 걸릴 수 있으니 그대로 두어도 됩니다\. 바라는 것이 있으면 언제든 진행을 맡은 "Claude Code" 대화창에 말하세요\. 예: "3회 더 해", "이 부분은 빼 줘", "먼저 시험부터 해" 5회 더 하기 멈추기$/],
    ['06-running-check', () => running({ waiting: ['검토'], members: members({}, { holds: true, quietSince: since(1) }) }, { task: 'check', change: 1 }), /확인하는 AI: 검토\(Codex\) 지금까지 1번 바뀌었고, 아직 남은 확인이 있습니다/],
    ['07-running-leader', () => running({}, { change: 2, checked: true }), /직접 고치거나 다음 차례를 정하는 중입니다\. 지금까지 2번 바뀌었고, 마지막 변경은 확인했습니다/],
    ['08-running-quiet', () => running({ waiting: ['구현'], members: members({ holds: true, quietSince: since(43), wakeable: false, note: 'watch_missing' }) }, { task: 'make', change: 2 }), /43분째 조용합니다/, true],
    ['09-running-dropped', () => running({ members: members({ dropped: 'quiet' }) }, { change: 2 }), /오래 조용해서 빠진 AI: 구현/],
    ['10-end-checked', () => running({ state: 'ended', reason: 'agreed' }, { change: 3, checked: true, outcome: 'checked' }), /마지막 변경까지 다른 AI 가 확인했습니다/],
    ['11-end-open', () => running({ state: 'ended', reason: 'finished' }, { change: 3, outcome: 'open' }), /확인하지 못한 것이 있습니다/],
    ['12-end-unchanged', () => running({ state: 'ended', reason: 'finished' }, { outcome: 'unchanged' }), /바뀐 것 없이 끝났습니다/],
    ['13-end-stopped', () => running({ state: 'ended', reason: 'stopped' }, { change: 1, outcome: 'open' }), /이미 고친 것은 그대로 있습니다\. 지금 일하는 AI/],
    ['14-end-no-answer', () => running({ state: 'ended', reason: 'no_answer' }, { change: 1, outcome: 'open' }), /오랫동안 답이 없어 끝났습니다/],
    ['15-running-discussion', () => running({ waiting: ['검토'] }, null), /^AI 토론 2\/5회 답을 기다리는 AI: 검토\(Codex\) 바라는 것이 있으면 언제든 진행을 맡은 "Claude Code" 대화창에 말하세요\. 예: "3회 더 해", "비용도 따져 봐", "이제 정리해" 5회 더 하기 멈추기$/],
  ]) {
    await step(`띠: ${name}`, async () => {
      await show(v());
      assert.match(await text('#turnBand'), says);
      assert.equal(await hostEval(`document.getElementById('turnBand').classList.contains('attention')`), yellow);
      assert.equal(await hostEval(`document.querySelectorAll('[data-turn-skip], [data-turn-out]').length`), 0, '함께 작업에는 건너뛰거나 빼는 버튼이 없다');
      await shot(name);
    });
  }
  const UNCHECKED = `휴대폰의 폭에서 가입 화면을 보지 못했습니다.\n결제 뒤의 화면은 시험 계정이 없어 열지 않았습니다.\n${LONG}`;
  const talk = { after: null, first: { text: '가입 화면이 너무 길다. 칸을 줄이고 검사도 맞춰 달라', by: 'ai' }, words: [], leavesOut: [], result: { answer: '이름과 전화번호 칸을 없애고 네 칸으로 줄였습니다. 검사 12개가 통과합니다.', aside: [], unchecked: UNCHECKED } };
  await step('확인하지 못한 것이 있는 끝: 띠의 [처음 말씀 보기] 가 여는 창에 줄을 지켜 글자로 있다', async () => {
    await show(running({ state: 'ended', reason: 'finished', talk }, { change: 3, outcome: 'open' }));
    assert.match(await text('#turnBand'), /처음 말씀 보기에서 읽을 수 있습니다\. 처음 말씀 보기 닫기$/);
    await shot('18-end-open-band');
    await hostEval(`document.querySelector('[data-turn="talk"]').click()`);
    assert.match(await text('#talkBody'), /확인하지 못한 것 휴대폰의 폭에서/);
    assert.equal(await hostEval(`[...document.querySelectorAll('#talkBody .talk-text')].some((e) => e.innerText.includes('못했습니다.\\n결제') && e.innerText.endsWith('shop<b>x</b>'))`), true);
    await shot('19-talk-unchecked');
    await hostEval(`document.getElementById('talkClose').click()`);
  });
  await step('커서를 기다리는 함께 작업의 띠', async () => {
    await show(running({ waiting: ['구현'], members: members({ holds: true, quietSince: since(3), cursor: true }) }, { task: 'make' }));
    assert.match(await text('#turnBand'), /저절로 넘기고 작업을 이어 갑니다/);
    await shot('20-running-cursor');
  });
  await step('휴대폰의 폭에서 내려 읽는 동안 폴더와 명령이 바뀌면 [시작] 옆에 보이고, 맡은 일의 도움말과 커서의 경고가 공동 작업의 글이다', async () => {
    const v = view({ talk: { ...talk, result: undefined }, members: [...members(job('가입 화면을 고친다'), job('고친 것을 읽는다')), member('설계', 'Codex')] });
    await size(NARROW);
    await show(v);
    await hostEval(`(() => { cursorToAi = false; renderTurns(); document.querySelector('[data-turn-edit="role:설계"]').click(); const b = document.querySelector('#turnDialog .box'); b.scrollTop = b.scrollHeight; })()`);
    await show({ ...v, seen: 'seen-new', changes: 1, make: { ...v.make, folder: 'D:/work/other', commands: ['node deploy.js'] } });
    await sleep(1200);
    const seen = (selector) => hostEval(`(() => { const e = document.querySelector('${selector}'); const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.left + 5, r.top + r.height / 2)); })()`);
    assert.equal(await seen('[data-turn="news"]'), false);
    assert.equal(await seen('[data-turn="news-foot"]'), true);
    assert.equal(await text('[data-turn="news-foot"]'), '방금 AI 가 바꾼 것: 작업');
    assert.match(await text('#turnBody'), /적지 않으면 진행하는 AI 가 정합니다\. .*공동 작업이 멈춰 기다릴 수/);
    await shot('21-request-changed');
    await hostEval('cursorToAi = true');
  });
  await step('닫힌 대화창과 원격 사람의 띠', async () => {
    await show(running({ waiting: ['구현'], members: members({ holds: true, quietSince: since(28), wakeable: false, note: 'watch_missing', closed: true }) }, { task: 'make', change: 1 }));
    assert.match(await text('#turnBand'), /대화창이 닫힌 것 같습니다/);
    assert.equal(await hostEval(`document.querySelector('[data-turn-take="구현"]').value`), 'line for 구현');
    await shot('22-running-closed');
    await hostEval('window.__limited = true');
    await show({ id: 'turn-remote', state: 'ended', screen: null, round: 2, rounds: 5, reason: 'no_answer', waiting: [], joint: { outcome: 'open' } });
    assert.match(await text('#turnBand'), /^AI 공동 작업 2\/5회 오랫동안 답이 없어 끝났습니다/);
    await shot('23-remote-no-answer');
    await hostEval('window.__limited = false');
  });
  await step('영어 화면', async () => {
    await open('en');
    await show(view({ topic: 'Sign-up form', members: [member('Build', 'Claude Code'), member('Check', 'Codex')], first: ['Build'] }));
    assert.match(await text('[data-turn-part="work"]'), /^Work Changes files in this folder: F:\/work\/shop/);
    await shot('16-request-folder-en');
    await show(running({ waiting: ['Build'], members: [member('Build', 'Claude Code', { holds: true, quietSince: since(12) }), member('Check', 'Codex')] }, { task: 'make', change: 1 }));
    assert.match(await text('#turnBand'), /^AI joint work, round 2 of 5 Making changes: Build/);
    await shot('17-running-quiet-en');
  });
  await step('화면에 스크립트 오류가 없다', async () => assert.deepEqual(problems, []));
} catch (e) {
  exitCode = 1;
  console.log(`실패  ${e.stack}`);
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
