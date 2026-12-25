// 실제 코어와 실제 호스트 화면으로 AI 토론 화면을 연다. 지어낸 토론(discussion.mjs)을 영어와 한국어, 밝은 화면과 어두운 화면, 넓은 창과 좁은 창으로
// 보고, 글이 500개인 토론을 그리는 시간을 재고, 토론 준비하기를 누르고, 의견을 남기고, 원문을 펴고, 글에 붙은 그림을 크게 열고, 골라서 AI 에게 보내고, [저장] 의 부탁을 보내고, 저장한 HTML 을 연다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-chat-summary/check/screen.check.mjs
// 카메라의 check/core.check.mjs 와 같은 틀이다. 코어는 이 프로세스 안에서 메모리 안의 SQLite 와 포트 0 으로 켠다(4320 서버와 data/ 는 쓰지 않는다).
// Edge 나 Chrome 이 필요하다(AIC_BROWSER). AIC_SHOTS 에 폴더를 주면 화면을 찍어 둔다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, PluginRunner, Reads } from '../../core/src/index.ts';
import { startCoreServer } from '../../core/src/host/server.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { Generations } from '../../core/src/generation/generation.ts';
import { discuss, joint, long, pictured } from './discussion.mjs';
import { svgUri } from '../src/pictures.ts';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = process.env.AIC_SHOTS ?? null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(process.env.AIC_CHECK_TMP ?? os.tmpdir(), 'aic-chat-summary-screen-'));
const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find((p) => fs.existsSync(p));
if (!browserPath) { console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다'); process.exit(2); }

// ---- 코어. 말마다 서버 하나와 작업 하나. blank 는 주제가 없는 첫 화면이고, long 은 100회 토론만큼 글이 많은 작업이다 ----
const runner = await PluginRunner.create();
const plugin = runner.load(pluginDir);
const plugins = new Map([[plugin.manifest.id, plugin]]);
const cores = {};
for (const [name, language] of [['en', 'en'], ['ko', 'ko'], ['blank', 'ko'], ['long', 'ko'], ['pics', 'ko'], ['joint', 'ko']]) {
  const storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  const key = await auth.issue(HUMAN_ID);
  const engine = new Engine(storage, runner, plugins);
  const reads = new Reads(engine);
  const server = await startCoreServer({ engine, auth, plugins, port: 0, language });
  const { documentId } = await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: language === 'ko' ? '모바일 앱 계획' : 'Mobile app plan', plugin: 'aic.chat-summary' });
  const ai = { documentId, participant: AI_ID, tool: { name: 'check' } };
  if (name === 'long') await long({ engine, storage, documentId, ai: AI_ID, texts: 500 });
  else if (name === 'pics') await pictured({ engine, storage, documentId, ai: AI_ID });
  else if (name === 'joint') await joint({ engine, storage, documentId, ai: AI_ID });
  else if (name !== 'blank') await discuss({ engine, storage, documentId, ai: AI_ID, human: HUMAN_ID, language, extra: language === 'ko' });
  cores[name] = { storage, server, key, engine, reads, ai, screens: new ConceptScreens(engine, reads), generations: new Generations(engine, reads) };
}

// ---- 브라우저 ----
const profile = path.join(tmp, 'profile');
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore' });
let list;
for (let i = 0; i < 150; i += 1) {
  try {
    const port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0];
    list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    if (list.find((t) => t.type === 'page')) break;
  } catch {}
  await sleep(100);
}
const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let seq = 0;
const waits = new Map();
const sessions = new Set();
const problems = [];
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const i = (seq += 1);
  waits.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
  ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
});
let theme = 'light';
const setTheme = async (value) => {
  theme = value;
  for (const s of [undefined, ...sessions]) await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] }, s).catch(() => {});
  await sleep(300);
};
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) { waits.get(m.id)?.(m); waits.delete(m.id); return; }
  if (m.method === 'Target.attachedToTarget') {
    const s = m.params.sessionId;
    sessions.add(s);
    for (const x of ['Runtime.enable', 'Log.enable', 'Page.enable']) send(x, {}, s).catch(() => {});
    send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] }, s).catch(() => {});
    send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false }, s).catch(() => {});
  }
  if (m.method === 'Target.detachedFromTarget') sessions.delete(m.params.sessionId);
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  // 검사의 코어는 사용 통계를 두지 않아 AIC 화면이 읽는 /api/usage-stats 가 404 다. 플러그인과 상관없다(카메라의 check 와 같다)
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon|\/api\/usage-stats$/.test(m.params.entry.url ?? '')) problems.push(`${m.params.entry.text}${m.params.entry.url ? ` (${m.params.entry.url})` : ''}`);
};
for (const x of ['Runtime.enable', 'Page.enable', 'Log.enable']) await send(x);
await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
const size = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });

async function waitFor(fn, what, ms = 15000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(100);
  }
  throw new Error(`기다리다 끝남: ${what}${last ? ` (${last.message})` : ''}`);
}
const main = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
/** 플러그인 화면 안에서 식을 셈한다. */
async function frame(expression) {
  for (const s of [undefined, ...sessions]) {
    let tree;
    try { tree = await send('Page.getFrameTree', {}, s); } catch { continue; }
    const frames = [];
    const walk = (n) => { frames.push(n.frame); for (const c of n.childFrames ?? []) walk(c); };
    walk(tree.frameTree);
    for (const f of frames.filter((x) => /\/plugin\/aic\.chat-summary\/ui\//.test(x.url))) {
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
/**
 * 토론을 준비할 수 있는 호스트처럼 답한다. AIC 의 토론 창은 호스트의 검사가 보므로, 여기서는 화면이 보낸 부름만 적고 그 창을 열지 않는다. 같은 window 의
 * 듣기는 먼저 건 것이 먼저 받으므로, 호스트의 스크립트가 돌기 전에 건다.
 */
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    if (window !== top) return;
    window.asked = [];
    window.addEventListener('message', (e) => {
      if (e.data?.aic !== 1 || e.data.method !== 'openDiscussion') return;
      e.stopImmediatePropagation();
      window.asked.push(e.data.params);
      e.source.postMessage({ aic: 1, id: e.data.id, result: { ok: true, opened: true } }, '*');
    }, true);
  })()` });
/** 화면의 스크립트가 도는 곳에서 식을 셈한다. 화면의 변수는 거기에만 있다. sandbox 화면은 따로 붙은 세션이다. 식이 참이 될 때까지 기다린다. */
const inScreen = (expression, what) => waitFor(async () => {
  for (const s of sessions) {
    const r = await send('Runtime.evaluate', { expression: `typeof caps === 'object' && 'edit' in caps && typeof discussView === 'function' ? (${expression}) : false`, returnByValue: true }, s).catch(() => null);
    if (r?.result?.value) return r.result.value;
  }
  return false;
}, what);
const withDiscussion = () => inScreen('caps.discussion = true, render(), true', '토론을 준비할 수 있는 화면');
/** 화면을 다시 그리고 자리를 잡는 데 걸리는 시간(밀리초). 다섯 번 가운데 가운데 값이다. */
const drawTime = () => inScreen(`[1, 2, 3, 4, 5].map(() => { const a = performance.now(); render(); document.body.offsetHeight; return performance.now() - a; }).sort((a, b) => a - b)[2] || 0.01`, '그리는 시간');
const text = () => frame(`document.getElementById('stage').innerText`);
const shows = (re) => waitFor(async () => re.test(await text()), String(re));
/** 요소의 가운데를 실제 마우스로 누른다. */
async function click(expr, modifiers = 0) {
  const b = await waitFor(() => frame(`(() => { const b = ${expr}; if (!b) return null; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 60), y: r.top + Math.min(r.height / 2, 14) }; })()`), expr);
  const f = await main(`(() => { const b = document.getElementById('view').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
  const at = { x: f.x + b.x, y: f.y + b.y, modifiers };
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button: 'left', clickCount: 1 });
  await sleep(250);
}
const button = (label) => `[...document.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(label)})`;
const toTop = () => frame(`(document.scrollingElement.scrollTop = 0, true)`);
/** 가로로 넘치는 것이 없는지 본다. */
const fits = async () => assert.ok(await frame(`document.documentElement.scrollWidth <= window.innerWidth`), '가로로 넘친다');
async function shot(name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await sleep(200);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `chat-summary-${name}.png`), Buffer.from(r.data, 'base64'));
}
const selection = async (c) => (await c.generations.readAnySelection(c.ai, null)).text;

const results = [];
/** AIC_ONLY=pictures 이면 그림의 단계만 돈다. */
let skip = process.env.AIC_ONLY === 'pictures';
async function step(name, fn) {
  if (skip) return;
  try {
    await fn();
    results.push(`통과: ${name}`);
  } catch (e) {
    results.push(`실패: ${name}: ${e.message}`);
    process.exitCode = 1;
  }
}

try {
  const { en, ko, blank, long: many, pics, joint: made } = cores;
  await size(1400, 1000);
  await send('Page.navigate', { url: `${en.server.url}/#key=${en.key}` });

  await step('영어, 밝은 화면: 요약과 한 줄의 의견 칸이 보이고 원문은 접혀 있다', async () => {
    await shows(/No app this year[\s\S]*Send[\s\S]*Original texts \(9\)/);
    assert.ok(await frame(`document.querySelector('textarea').offsetHeight`) < 40, '의견 칸은 한 줄로 시작한다');
    await fits();
    await shot('01-en-light');
  });
  await step('어두운 화면', async () => {
    await setTheme('dark');
    await shot('02-en-dark');
    await setTheme('light');
  });
  await step('[New discussion]: 칸이 열리고 커서가 그 안에 있으며, 적은 주제가 AIC 로 가고, Esc 로 닫힌다', async () => {
    await withDiscussion();
    await click(button('New discussion'));
    assert.equal(await frame(`document.activeElement.dataset.field`), 'discuss');
    await send('Input.insertText', { text: 'Should we open a second shop' });
    await fits();
    await shot('02-en-new-discussion');
    await click(button('Set up the discussion'));
    assert.deepEqual(await waitFor(() => main('window.asked.length ? window.asked : null'), '토론 창을 여는 부름'), [{ topic: 'Should we open a second shop' }]);
    await click(`document.querySelector('[data-field="discuss"]')`);
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await waitFor(() => frame(`document.activeElement.dataset.field === 'new-discussion' && !document.querySelector('.discuss')`), '닫힌 칸');
    await toTop();
  });
  await step('원문을 편다. 사람의 의견도 사람의 이름으로 있다', async () => {
    await click(button('Original texts (9)'));
    assert.match(await text(), /Newest first[\s\S]*Closed\. Everyone who answered agreed[\s\S]*There is no budget for an app[\s\S]*Review \(AI, Codex\)/);
    await frame(`(document.querySelector('[data-target="sy2"]').scrollIntoView(), true)`);
    await shot('03-en-texts');
  });
  await step('글을 고르면 위에 칸이 뜨고, 말과 함께 AI 에게 간다. Ctrl 로 더 고른다', async () => {
    await click(`document.querySelector('[data-target="sy2"] .text')`);
    await click(`document.querySelector('[data-target="sy4"] .text')`, 2);
    assert.equal(await frame(`document.getElementById('quickCount').textContent`), '2 selected');
    await shot('04-en-selected');
    await click(`document.getElementById('quickSaid')`);
    await send('Input.insertText', { text: 'Compare these two' });
    await click(`document.getElementById('quickSend')`);
    const got = await waitFor(async () => { const x = await selection(en); return /Compare these two/.test(x) && x; }, 'AI 가 읽은 선택');
    assert.match(got, /\(sy2\) Text sy2 by Review \(AI, Codex\)[\s\S]*\(sy4\)/);
    await click(`document.querySelector('[data-target="sy2"] .text')`);
    await click(`document.querySelector('[data-target="sy2"] .text')`);
    await click(button('Original texts (9)'));
    await toTop();
  });
  await step('[Save]: 두 가지가 나오고, 누르면 부탁이 AI 에게 간다', async () => {
    await click(button('Save'));
    await shot('05-en-save');
    await click(button('Save to a Process Log'));
    await waitFor(async () => /Save these topics to a Process Log in this work\./.test(await selection(en)), '저장 부탁');
  });
  await step('의견을 쓰면 칸이 늘어나고, 보내면 사람의 글로 저장되고 AI 들이 읽는다고 알린다', async () => {
    await click(`document.querySelector('textarea')`);
    await send('Input.insertText', { text: 'Ask the shop manager first.\nThen test it in one shop.\nTell me the cost.' });
    assert.ok(await frame(`document.querySelector('textarea').offsetHeight`) > 60, '쓴 만큼 늘어난다');
    await shot('06-en-writing');
    await click(button('Send'));
    await waitFor(async () => /at their next turn/.test(await frame(`document.getElementById('toast').textContent`)), '알림');
    assert.match(await text(), /Opinions not in the summary yet[\s\S]*Written after the discussion was closed[\s\S]*Ask the shop manager first/);
    assert.equal(await frame(`document.querySelector('textarea').value`), '');
    await shot('07-en-opinion');
  });
  await step('저장한 HTML: 혼자 열리고 요약과 원문이 있으며 오류가 없다', async () => {
    const saved = await en.screens.saveOutputByAi(en.ai, null, { format: 'html' });
    const res = await fetch(`${en.server.url}/api/documents/${en.ai.documentId}/outputs/${saved.output}/file`, { headers: { authorization: `Bearer ${en.key}` } });
    const file = path.join(tmp, 'saved.html');
    fs.writeFileSync(file, await res.text());
    await size(1000, 1000);
    await send('Page.navigate', { url: pathToFileURL(file).href });
    await waitFor(async () => /No app this year/.test(await main('document.body.innerText')), '저장한 파일');
    await main(`document.querySelector('details').open = true`);
    assert.match(await main('document.body.innerText'), /Ask the shop manager[\s\S]*Closed\. Everyone who answered agreed/);
    await shot('08-saved-html');
  });

  await size(1400, 1000);
  await send('Page.navigate', { url: `${ko.server.url}/#key=${ko.key}` });
  await step('한국어: 화면 글이 한국어이고 요약 뒤의 글 수가 보인다', async () => {
    await shows(/정한 것[\s\S]*남은 것[\s\S]*요약 뒤에 글 2개[\s\S]*보내기[\s\S]*원문 8개/);
    await fits();
    await shot('09-ko-light');
  });
  await step('한국어, 좁은 창과 어두운 화면', async () => {
    await size(400, 860);
    // 호스트의 안내 칸(팁, AI 연결)을 닫아 플러그인 화면이 넓게 보이게 한다
    await main(`[...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === '닫기' && b.offsetParent).forEach((b) => b.click())`);
    await sleep(500);
    await fits();
    await shot('10-ko-phone');
    await setTheme('dark');
    await shot('11-ko-phone-dark');
    await setTheme('light');
  });

  await size(1400, 1000);
  await send('Page.navigate', { url: `${blank.server.url}/#key=${blank.key}` });
  await step('주제가 없는 첫 화면: 여러 AI 와 토론하기가 위에 있고, 좁은 창에서도 넘치지 않는다', async () => {
    await shows(/아직 내용이 없습니다/);
    await withDiscussion();
    await shows(/여러 AI 와 토론하기[\s\S]*토론 준비하기[\s\S]*AIC 가 열려 있는 AI 대화를[\s\S]*아직 내용이 없습니다/);
    // 막 연 호스트는 위의 알림을 뒤늦게 붙여 화면이 아래로 밀린다. 누른 곳이 칸이 될 때까지 다시 누른다
    await waitFor(async () => {
      await click(`document.querySelector('[data-field="discuss"]')`);
      return frame(`document.activeElement?.dataset.field === 'discuss'`);
    }, '주제 칸의 커서');
    await send('Input.insertText', { text: '두 번째 가게를 열까' });
    await fits();
    await shot('12-ko-first');
    await size(400, 860);
    await main(`[...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === '닫기' && b.offsetParent).forEach((b) => b.click())`);
    await sleep(500);
    await fits();
    await setTheme('dark');
    await shot('13-ko-first-phone-dark');
    await setTheme('light');
    await click(button('토론 준비하기'));
    assert.deepEqual(await waitFor(() => main('window.asked.length ? window.asked : null'), '토론 창을 여는 부름'), [{ topic: '두 번째 가게를 열까' }]);
  });

  await size(1400, 1000);
  await send('Page.navigate', { url: `${many.server.url}/#key=${many.key}` });
  await step('글이 500개인 토론: 요약이 먼저 보이고, 펴면 새 글 30개가 새것부터 나오며, 모두 펴도 빨리 그린다', async () => {
    await shows(/500번째 글까지의 결론[\s\S]*원문 500개/);
    const folded = await drawTime();
    await click(button('원문 500개'));
    assert.equal(await frame(`document.querySelectorAll('.say').length`), 30);
    assert.match(await frame(`document.querySelector('.say').textContent`), /500번째 글/);
    const first = await drawTime();
    await frame(`(document.querySelector('.fold').scrollIntoView(), true)`);
    assert.ok(await frame(`document.querySelector('.say').getBoundingClientRect().bottom < innerHeight`), '펴면 가장 새 글이 바로 보인다');
    await fits();
    await shot('14-ko-long');
    const more = `[...document.querySelectorAll('button')].find((b) => /^앞의 글 \\d+개 더 보기$/.test(b.textContent))`;
    await click(more);
    assert.equal(await frame(`document.querySelectorAll('.say').length`), 80);
    await click(`document.querySelector('[data-target="sy440"] .text')`);
    // 읽는 사이에 새 글이 와도 읽던 글은 제자리에 있다. 새 글은 위에 더해진다
    const at = () => frame(`Math.round(document.querySelector('[data-target="sy440"]').getBoundingClientRect().top)`);
    const before = await at();
    await long({ engine: many.engine, storage: many.storage, documentId: many.ai.documentId, ai: AI_ID, texts: 5, topic: 'tp1', from: 501 });
    await waitFor(() => frame(`Boolean(document.querySelector('[data-target="sy505"]'))`), '새 글');
    assert.ok(Math.abs((await at()) - before) <= 2, `${before} 에서 ${await at()} 로 밀렸다`);
    for (let i = 0; i < 10 && await frame(`Boolean(${more})`); i += 1) await click(more);
    assert.equal(await frame(`document.querySelectorAll('.say').length`), 505);
    const all = await drawTime();
    results.push(`  그리는 시간: 접은 때 ${folded.toFixed(1)}ms, 30개 ${first.toFixed(1)}ms, 505개 ${all.toFixed(1)}ms`);
    assert.ok(folded < 100 && first < 100 && all < 500, '그리는 시간');
  });
  skip = false;
  await size(1400, 1000);
  await send('Page.navigate', { url: `${pics.server.url}/#key=${pics.key}` });
  const closeNotices = () => main(`[...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === '닫기' && b.offsetParent).forEach((b) => b.click())`);
  /** 그림이 모두 그려졌고 글의 칸 안에 든다. */
  const drawn = () => waitFor(() => frame(`(() => { const all = [...document.querySelectorAll('.pic img')]; return all.length === 4 && all.every((i) => i.complete && i.naturalWidth > 0 && i.offsetHeight > 0 && i.getBoundingClientRect().right <= innerWidth); })()`), '그려진 그림 넷');
  const escape = async () => { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); };
  const seen = (id) => frame(`(document.querySelector('[data-target="${id}"]').scrollIntoView(), true)`);
  await step('글의 그림: 글 아래에 제목과 함께 보이고, 아주 넓거나 긴 그림도 화면을 밀지 않는다. 어두운 화면에서도 흰 종이 위에 있다', async () => {
    await shows(/원문 2개/);
    await closeNotices();
    // 막 연 호스트의 알림이 화면을 밀어 누른 곳이 어긋날 수 있다. 펴질 때까지 다시 누른다
    await waitFor(async () => {
      if (await frame(`Boolean(document.querySelector('.say'))`)) return true;
      await click(button('원문 2개'));
      return false;
    }, '편 원문');
    await drawn();
    await fits();
    await seen('sy1');
    assert.ok(await frame(`(() => { const [a, b] = ['pc1', 'pc2'].map((id) => document.querySelector('[data-field="' + id + '"]').getBoundingClientRect()); return a.top === b.top && a.right < b.left; })()`), '두 장이 나란히 놓인다');
    await shot('15-pictures-light');
    await seen('sy2');
    await shot('16-pictures-wide-and-long');
    await setTheme('dark');
    await seen('sy1');
    assert.equal(await frame(`getComputedStyle(document.querySelector('.pic img')).backgroundColor`), 'rgb(255, 255, 255)');
    await shot('17-pictures-dark');
    await setTheme('light');
  });
  await step('그림을 누르면 크게 열리고, 끌어서 끝까지 보며, Escape 와 [닫기]와 바깥 누르기로 닫힌다. 글을 고른 것으로 치지 않는다', async () => {
    const isOpen = () => frame(`Boolean(document.querySelector('.big'))`);
    await click(`document.querySelector('[data-field="pc2"]')`);
    assert.ok(await isOpen());
    assert.ok(await frame(`(() => { const r = document.querySelector('.big img').getBoundingClientRect(); return r.width > 800 && r.right <= innerWidth && r.bottom <= innerHeight; })()`), '창에 맞게 커진다');
    await shot('18-picture-open');
    await escape();
    assert.equal(await isOpen(), false);
    assert.equal(await frame(`document.activeElement.dataset.field`), 'pc2');
    assert.equal(await frame(`document.querySelectorAll('.picked').length`), 0);
    await click(`document.querySelector('[data-field="pc4"]')`);
    // 화살표와 Tab 이 뒤의 화면에 닿지 않는다
    const behind = await frame(`document.scrollingElement.scrollTop`);
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 });
    await waitFor(() => frame(`document.querySelector('.big .sheet').scrollTop > 100`), 'PageDown 으로 내려간 그림');
    assert.equal(await frame(`document.scrollingElement.scrollTop`), behind);
    for (let i = 0; i < 4; i += 1) {
      for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      assert.ok(await frame(`document.activeElement === document.body || Boolean(document.activeElement.closest('.big'))`), 'Tab 이 뒤로 샜다');
    }
    assert.ok(await frame(`(() => { const s = document.querySelector('.big .sheet'); s.scrollTop = 1e6; return s.scrollTop > 1000 && document.querySelector('.big img').getBoundingClientRect().bottom <= innerHeight; })()`), '긴 그림의 끝까지 간다');
    await shot('19-picture-open-long');
    await click(`document.querySelector('.big .btn')`);
    assert.equal(await isOpen(), false);
    await click(`document.querySelector('[data-field="pc3"]')`);
    await shot('20-picture-open-wide');
    await click(`document.querySelector('.big .sheet')`);
    assert.equal(await isOpen(), false, '그림 밖을 누르면 닫힌다');
  });
  await step('폭 375: 그림이 칸에 맞게 줄고, 크게 열면 글자를 읽을 수 있다', async () => {
    await size(375, 800);
    await closeNotices();
    await sleep(500);
    await drawn();
    await fits();
    await seen('sy1');
    await shot('21-pictures-375');
    await click(`document.querySelector('[data-field="pc1"]')`);
    assert.ok(await frame(`document.querySelector('.big img').offsetWidth`) >= 780, '좁은 창에서는 그림의 크기대로 열고 끌어서 본다');
    await shot('22-picture-open-375');
    for (const [type, x, buttons] of [['mousePressed', 300, 1], ['mouseMoved', 200, 1], ['mouseMoved', 100, 1], ['mouseReleased', 100, 0]]) await send('Input.dispatchMouseEvent', { type, x, y: 400, button: 'left', buttons, clickCount: 1 });
    assert.equal(await frame(`document.querySelector('.big .sheet').scrollLeft`), 200, '마우스로 끌어서 본다');
    await escape();
    await size(1400, 1000);
  });
  await step('저장한 HTML 의 그림', async () => {
    const saved = await pics.screens.saveOutputByAi(pics.ai, null, { format: 'html' });
    const res = await fetch(`${pics.server.url}/api/documents/${pics.ai.documentId}/outputs/${saved.output}/file`, { headers: { authorization: `Bearer ${pics.key}` } });
    const file = path.join(tmp, 'pictures.html');
    fs.writeFileSync(file, await res.text());
    await send('Page.navigate', { url: pathToFileURL(file).href });
    await waitFor(() => main(`(document.querySelector('details').open = true, [...document.images].length === 4 && [...document.images].every((i) => i.complete && i.naturalWidth > 0))`), '저장한 파일의 그림');
    assert.deepEqual(await main(`[...document.images].map((i) => i.offsetWidth).sort((a, b) => a - b)`).then((w) => [w[0] >= 390, w[3] >= 5900]), [true, true], '아주 넓거나 긴 그림도 읽을 크기다');
    assert.equal(await main(`[...document.querySelectorAll('.pic')].filter((f) => f.scrollWidth > f.clientWidth).length`), 1, '아주 넓은 그림에만 스크롤 막대가 있다');
    assert.ok(await main(`document.documentElement.scrollWidth <= innerWidth`), '가로로 넘친다');
    await main(`document.querySelector('figure').scrollIntoView()`);
    await shot('23-saved-pictures');
  });
  await step('검사를 지나지 않은 SVG 라도 img 안에서는 스크립트가 돌지 않고 바깥 주소를 부르지 않는다', async () => {
    let called = 0;
    const outside = http.createServer((_q, a) => { called += 1; a.end(); });
    await new Promise((ready) => { outside.listen(0, '127.0.0.1', ready); });
    const at = `http://127.0.0.1:${outside.address().port}`;
    const evil = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 50" onload="top.pwned = 1; fetch('${at}/a')"><script>top.pwned = 1; fetch('${at}/b')</script><style>@import "${at}/c.css"; rect { fill: url(${at}/d#x) }</style><image href="${at}/e.png" width="9" height="9"/><foreignObject width="80" height="50"><img xmlns="http://www.w3.org/1999/xhtml" src="${at}/f.png"/></foreignObject><rect width="80" height="50"/></svg>`;
    await main(`new Promise((done) => { const i = new Image(); i.onload = i.onerror = done; i.src = ${JSON.stringify(svgUri(evil))}; document.body.prepend(i); })`);
    await sleep(700);
    assert.deepEqual([called, await main('typeof window.pwned')], [0, 'undefined']);
    outside.close();
  });
  await size(1400, 1000);
  await send('Page.navigate', { url: `${made.server.url}/#key=${made.key}` });
  await step('함께 작업의 사실: 글 아래에 작게 보이고, 긴 경로도 좁은 창을 밀지 않는다. 저장한 HTML 에도 있다', async () => {
    await shows(/원문 7개/);
    await closeNotices();
    await waitFor(async () => {
      if (await frame(`Boolean(document.querySelector('.say'))`)) return true;
      await click(button('원문 7개'));
      return false;
    }, '편 원문');
    assert.match(await frame(`[...document.querySelectorAll('.made')].map((e) => e.textContent).join('\\n')`), /^변경 3 확인: 문제 없음\n[^]*변경 2\(사람이 고침\)[^]*변경 1 확인: 문제 있음\. 그 뒤에 다시 바뀌었습니다[^]*외 4개/);
    await fits();
    await shot('24-joint-light');
    await size(375, 800);
    await closeNotices();
    await sleep(500);
    await fits();
    await seen('sy2');
    await shot('25-joint-375');
    await setTheme('dark');
    await shot('26-joint-375-dark');
    await setTheme('light');
    const saved = await made.screens.saveOutputByAi(made.ai, null, { format: 'html' });
    const res = await fetch(`${made.server.url}/api/documents/${made.ai.documentId}/outputs/${saved.output}/file`, { headers: { authorization: `Bearer ${made.key}` } });
    const file = path.join(tmp, 'joint.html');
    fs.writeFileSync(file, await res.text());
    await send('Page.navigate', { url: pathToFileURL(file).href });
    await waitFor(() => main(`(document.querySelector('details').open = true, document.querySelectorAll('.made').length === 9)`), '저장한 파일의 사실');
    assert.ok(await main(`document.documentElement.scrollWidth <= innerWidth`), '가로로 넘친다');
    await shot('27-joint-saved');
  });
  assert.equal(problems.length, 0, `브라우저 오류: ${problems.join(' / ')}`);
} catch (e) {
  results.push(`실패: ${e.message}`);
  process.exitCode = 1;
} finally {
  console.log(results.join('\n'));
  // 브라우저에게 스스로 끝내라고 먼저 말한다. Windows 에서는 kill 만으로 Edge 가 남을 수 있다(카메라의 check 와 같다)
  await Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]);
  ws.close();
  browser.kill();
  for (const c of Object.values(cores)) { await c.server.close(); await c.storage.close(); }
  await sleep(300);
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
process.exit(process.exitCode ?? 0);
