// 실제 코어와 실제 호스트 화면으로 AI Agents 화면을 연다. 지어낸 계획을 영어와 한국어, 밝은 화면과 어두운 화면, 넓은 창과 좁은 창으로 보고, 책상을 누르고,
// 코어가 보내는 turns 알림의 모양으로 시간을 보이고, 사진을 찍는다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-agent/check/screen.check.mjs
// AI Discussion 의 check/screen.check.mjs 와 같은 틀이다. 코어는 이 프로세스 안에서 메모리 안의 SQLite 와 포트 0 으로 켠다.
// Edge 나 Chrome 이 필요하다(AIC_BROWSER). AIC_SHOTS 에 폴더를 주면 화면을 찍어 둔다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, PluginRunner, Reads, pluginSnapshot } from '../../core/src/index.ts';
import { startCoreServer } from '../../core/src/host/server.ts';
import { askOf, LEAD, member, textPlan } from './plans.mjs';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = process.env.AIC_SHOTS ?? null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(process.env.AIC_CHECK_TMP ?? os.tmpdir(), 'aic-agent-screen-'));
const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find((p) => fs.existsSync(p));
if (!browserPath) { console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다'); process.exit(2); }

// ---- 코어. 말마다 서버 하나와, 한 번 되돌아간 뒤 마지막 평가를 하는 중인 계획 하나 ----
const runner = await PluginRunner.create();
const plugin = runner.load(pluginDir);
const plugins = new Map([[plugin.manifest.id, plugin]]);
const cores = {};
for (const language of ['en', 'ko']) {
  const storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  const key = await auth.issue(HUMAN_ID);
  const engine = new Engine(storage, runner, plugins);
  const reads = new Reads(engine);
  const server = await startCoreServer({ engine, auth, plugins, port: 0, language });
  const { documentId } = await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: 'Plan', plugin: 'aic.agent' });
  const ai = { documentId, participant: AI_ID, tool: { name: 'check' } };
  const latest = () => storage.transaction(documentId, async (t) => (await t.latestRevision()));
  let n = 0;
  const act = async (writer, turn, steps) => { const r = await engine.apply({ ...ai, writer, ...(turn ? { turn } : {}) }, { requestId: `c${(n += 1)}`, base: await latest(), steps }); assert.equal(r.ok, true, JSON.stringify(r)); };
  const say = (text, more = {}) => ({ op: 'run.say', input: { plan: 'pl1', text, ...more } });
  await act(LEAD, null, [{ op: 'plan.write', as: '$p', input: textPlan() }]);
  const snap = await storage.transaction(documentId, async (t) => pluginSnapshot(await engine.history.view(t, AI_ID)));
  await act(LEAD, askOf(runner.call(plugin, 'project', [snap, null, []]).text), [say('Opening')]);
  const give = (to) => ({ do: 'give', to, members: ['Writer', 'Critic', 'Judge'] });
  await act(member('Writer'), { do: 'answer' }, [say('Tidewater tracks tides for 40 harbors.', { outcome: 'done' })]);
  await act(LEAD, give(['Critic', 'Judge']), [say('Please check')]);
  await act(member('Critic'), { do: 'answer' }, [say('Paragraph 2 is unclear', { outcome: 'problems' })]);
  await act(member('Judge', 'Claude Code'), { do: 'answer' }, [say('Numbers right', { outcome: 'done' })]);
  await act(LEAD, give(['Writer']), [say('Make paragraph 2 clear')]);
  await act(member('Writer'), { do: 'answer' }, [say('Rewrote paragraph 2', { outcome: 'done' })]);
  await act(LEAD, give(['Critic', 'Judge']), [say('Check again')]);
  await act(member('Critic'), { do: 'answer' }, [say('Clear now', { outcome: 'done' })]);
  await act(member('Judge', 'Claude Code'), { do: 'answer' }, [say('Right', { outcome: 'done' })]);
  await act(LEAD, give(['Judge']), [say('Final evaluation')]);
  cores[language] = { server, key };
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
const inScreen = (expression, what) => waitFor(async () => {
  for (const s of sessions) {
    const r = await send('Runtime.evaluate', { expression: `typeof caps === 'object' && typeof deskView === 'function' && concept ? (${expression}) : false`, returnByValue: true }, s).catch(() => null);
    if (r?.result?.value) return r.result.value;
  }
  return false;
}, what);
const text = () => inScreen(`document.getElementById('stage').innerText`, '화면의 글');
const fits = async () => assert.ok(await inScreen(`document.documentElement.scrollWidth <= window.innerWidth + 1 ? 'yes' : 'no'`, 'width') === 'yes', '가로로 넘친다');
/** 코어가 보내는 turns 알림의 모양. 이 검사의 토론은 코어에 없으므로 화면의 변수에 바로 넣는다. */
const seats = (minutes) => `turnsNow = { state: 'running', waiting: ['Judge'], seats: [{ name: 'Claude Code', lead: true, app: 'Claude Code', state: 'idle' }, { name: 'Writer', app: 'Codex', state: 'idle' }, { name: 'Critic', app: null, state: 'idle' }, { name: 'Judge', app: 'Claude Code', background: true, state: 'working', since: new Date(Date.now() - ${minutes} * 60000).toISOString() }] }, render(), true`;
async function shot(name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await sleep(300);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `agent-${name}.png`), Buffer.from(r.data, 'base64'));
}
const results = [];
async function step(name, fn) {
  try { await fn(); results.push(`통과: ${name}`); } catch (e) { results.push(`실패: ${name}: ${e.message}`); process.exitCode = 1; }
}
try {
  await size(1400, 900);
  await send('Page.navigate', { url: `${cores.en.server.url}/#key=${cores.en.key}` });
  await step('넓은 창: 책상, 선, 설명이 한 화면에 있고 가로로 넘치지 않는다', async () => {
    await inScreen(seats(12), 'turns');
    await waitFor(async () => /Final evaluation, working/.test(await text()), '책상');
    assert.match(await text(), /Running\. Judge working, 12 min/);
    assert.match(await text(), /Claude Code, background, working, 12 min/);
    assert.ok(await inScreen(`document.querySelectorAll('.desk').length === 5 && document.querySelectorAll('polyline').length >= 4 ? 'ok' : false`, '책상과 선'));
    await fits();
    await shot('01-wide');
  });
  await step('책상을 누르면 그 설명이 옆에 보인다', async () => {
    await inScreen(`(document.querySelector('[data-target="rl2"]').click(), true)`, '누르기');
    await waitFor(async () => /Writer[\s\S]*Write the note done[\s\S]*Gets/.test(await text()), '설명');
    await shot('02-wide-picked');
  });
  await step('좁은 창: 한 열로 놓고 되돌아가기는 책상 안에 글로 적는다', async () => {
    await size(420, 900);
    await waitFor(async () => /If problems: back to 1, up to 1 times/.test(await text()), '좁은 배치');
    await fits();
    await shot('03-narrow');
  });
  await step('한국어, 어두운 화면', async () => {
    await size(1280, 800);
    await setTheme('dark');
    await send('Page.navigate', { url: `${cores.ko.server.url}/#key=${cores.ko.key}` });
    await waitFor(async () => /평가/.test(await text()), '한국어');
    await inScreen(seats(3), 'turns');
    await shot('04-ko-dark');
  });
} finally {
  console.log(results.join('\n'));
  if (problems.length) console.log(`브라우저의 오류:\n${problems.join('\n')}`);
  ws.close();
  browser.kill();
  for (const c of Object.values(cores)) await c.server.close();
  await sleep(500);
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  process.exit(process.exitCode ?? 0);
}
