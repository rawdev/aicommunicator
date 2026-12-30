// AI Agents(aic.agent)를 실제 코어의 차례와 실제 호스트 화면으로 본다. 시작 창과 띠의 "빼지 않고 기다립니다" 줄, 코어가 보낸 turns 알림으로 그린 책상의 시간, [멈추기] 뒤의
// 책상이다. npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/agent.check.mjs
// 임시 데이터 폴더와 포트 0 으로 코어를 이 프로세스에 켠다. AI 대화는 흉내(MCP 연결)이고 실제 Claude 와 Codex 는 부르지 않는다. 화면 사진은 AIC_SHOTS 폴더에 남긴다.
import '../test-env.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { newAiConnection } from '../../packages/core/src/host/start-guide.ts';
import { startCore } from '../../packages/core/src/start.ts';
import { askOf, textPlan } from '../../packages/plugin-agent/check/plans.mjs';
import { choose } from '../e2e/start-helper.ts';

process.env.AIC_NO_BROWSER = '1';
const shots = process.env.AIC_SHOTS ?? null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-agent-check-'));
const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && fs.existsSync(p));
if (!browserPath) { console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다'); process.exit(2); }

// ---- 코어와 흉내 낸 대화 ----
const core = await startCore({ port: 0, data: path.join(tmp, 'data'), language: 'ko', pluginDirs: [path.resolve(import.meta.dirname, '../../packages')], watchCommand: 'aic-test watch', aiConnection: newAiConnection(), openScreen: () => true, log: () => {}, error: () => {} });
const uuid = (n) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const http = async (p) => (await fetch(core.url + p, { headers: { authorization: `Bearer ${core.keys.human}` } })).json();
const clients = [];
const watches = [];
const chat = async (n) => {
  const client = new Client({ name: 'claude-code', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${core.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${core.keys.ai}`, 'x-aic-chat': uuid(n) } } }));
  clients.push(client);
  return async (tool, args) => { const text = (await client.callTool({ name: tool, arguments: args })).content.map((c) => c.text ?? '').join('\n'); return text.startsWith('{') ? JSON.parse(text) : { text }; };
};
const watch = async (n) => {
  const stop = new AbortController();
  watches.push(stop);
  const res = await fetch(`${core.url}/api/documents/${doc}/events?chat=${uuid(n)}`, { headers: { authorization: `Bearer ${core.keys.ai}` }, signal: stop.signal });
  void (async () => { for await (const _ of res.body); })().catch(() => undefined);
};
const lead = await chat(1);
const doc = (await choose(core.url, core.keys.human, await lead('create_document', { title: 'Plan', plugin: 'aic.agent' }))).documentId;
let n = 0;
const act = async (who, turn, steps) => {
  const r = await who('apply_operation', { document: doc, request_id: `a-${(n += 1)}`, base_revision: (await http(`/api/documents/${doc}/instances`)).latest, steps, ...(turn ? { turn } : {}) });
  assert.equal(r.ok, true, JSON.stringify(r));
};
const say = (text, more = {}) => ({ op: 'run.say', input: { plan: 'pl1', text, ...more } });
await watch(1);
await act(lead, null, [{ op: 'plan.write', input: textPlan() }]);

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
    for (const f of frames.filter((x) => /\/plugin\/aic\.agent\/ui\//.test(x.url))) {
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
const inMain = (expression, what) => waitFor(() => main(expression), what);
const plugin = () => frame(`document.getElementById('stage').textContent`);
async function shot(name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await sleep(300);
  fs.writeFileSync(path.join(shots, `agent-run-${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
}
let passed = 0;
async function step(name, fn) {
  try { await fn(); passed += 1; console.log(`통과  ${name}`); } catch (e) { process.exitCode = 1; console.log(`실패  ${name}: ${e.message}`); await shot(`fail-${passed}`); throw e; }
}
try {
  await size(1500, 950);
  await send('Page.navigate', { url: `${core.url}/?document=${doc}#key=${core.keys.human}` });
  await step('초안: 책상이 보이고 아직 요청하지 않았다고 적는다', async () => {
    await waitFor(async () => /초안/.test(await plugin()) && /Final evaluation, 기다림/.test(await plugin()), '초안의 책상');
  });
  const members = new Map();
  await step('요청: 시작 창에 순서와 "조용해도 빼지 않고 기다립니다." 가 있다', async () => {
    const ask = askOf((await lead('read_concept', { document: doc })).text);
    await act(lead, { ...ask, topic: 'Launch note', words: ['Run this plan with several AIs'] }, [say('Opening: the plan is on the screen.')]);
    await inMain(`document.querySelector('[data-turn="hold"]')?.textContent.includes('조용해도 빼지 않고 기다립니다.')`, '시작 창의 hold 줄');
    assert.ok(await main(`document.body.innerText.includes('Write the note') || [...document.querySelectorAll('textarea,input')].some((x) => x.value.includes('Write the note'))`), '맡은 일에 단계가 있다');
    assert.doesNotMatch(await plugin(), /일하는 중/, '[시작] 전에는 일하는 책상이 없다');
    await shot('1-ask');
    for (const [i, m] of (await http(`/api/documents/${doc}/turns`)).turns.members.entries()) {
      const who = await chat(i + 2);
      members.set(m.name, who);
      await act(who, { do: 'join', as: /as:"([^"]+)"/.exec(m.pasteLine)[1] }, []);
      await watch(i + 2);
    }
  });
  await step('[시작] 을 누르면 첫 책상이 일하는 중이고, 코어가 알린 시간이 보인다', async () => {
    const start = `[...document.querySelectorAll('dialog button, [role="dialog"] button')].find((b) => b.textContent.trim() === '시작')`;
    await inMain(`(() => { const b = ${start}; return Boolean(b && !b.disabled && b.getAttribute('aria-disabled') !== 'true'); })()`, '누를 수 있는 [시작]');
    await main(`${start}.click()`);
    await waitFor(async () => /진행 중\. Writer 일하는 중, 0분째/.test(await plugin()), '책상의 시간');
    await shot('2-running');
  });
  await step('단계가 끝나면 다음 책상들이 함께 일하는 중이 된다', async () => {
    await act(members.get('Writer'), { do: 'answer' }, [say('Note v1', { outcome: 'done' })]);
    await act(lead, { do: 'give', to: ['Critic', 'Judge'] }, [say('Please check')]);
    await waitFor(async () => { const x = await plugin(); return /Write the note, 끝남/.test(x) && /Critic 일하는 중/.test(x) && /Judge 일하는 중/.test(x); }, '함께 하는 두 책상');
    await shot('3-together');
  });
  await step('[멈추기] 를 누르면 일하던 책상이 "멈춤" 이 된다', async () => {
    await main(`document.querySelector('[data-turn="stop"]').click()`);
    await sleep(400);
    await main(`(() => { const b = [...document.querySelectorAll('dialog[open] button, [role="alertdialog"] button')].find((x) => x.textContent.trim() === '멈추기'); b?.click(); return Boolean(b); })()`);
    await waitFor(async () => /Read as a new user, 멈춤/.test(await plugin()), '멈춘 책상');
    assert.doesNotMatch(await plugin(), /일하는 중/);
    await shot('4-stopped');
  });
  await step('화면에 스크립트 오류가 없다', async () => assert.deepEqual(problems, []));
  console.log(`\n${passed} 통과`);
} catch { /* step 이 적었다 */ } finally {
  ws.close();
  browser.kill();
  for (const w of watches) w.abort();
  for (const c of clients) await c.close().catch(() => undefined);
  await core.close();
  await sleep(500);
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  process.exit(process.exitCode ?? 0);
}
