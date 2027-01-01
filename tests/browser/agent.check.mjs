// 임시 코어, 모의 대화와 백그라운드 AI로 설계, 사용자 승인, 실제 실행과 선택을 확인한다.
// AIC_SHOTS에 시험 화면을 남긴다. AIC_ONLY_RUN=1로 실행 관련 검사만 할 수 있다.
// node --import tsx tests/browser/agent.check.mjs
import '../test-env.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newAiConnection } from '../../packages/core/src/host/start-guide.ts';
import { startCore } from '../../packages/core/src/start.ts';
import { CursorSetting } from '../../packages/core/src/settings/cursor.ts';
import { makeRoutine, makeDeskRoutine, makeLoop, addRole, task } from '../agent-fixture.ts';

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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-agent-designer-'));
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(shots, { recursive: true });
const watches = [];
const jobs = [];
const runner = {
  status: async (engine) => ({
    engine,
    app: engine === 'codex' ? 'Codex' : 'Claude Code',
    ready: true,
    why: null,
    pays: 'plan',
    account: 'demo',
    readsFiles: true,
    models: [
      { id: 'std', name: 'Standard', efforts: ['low', 'high'], isDefault: true },
      { id: 'plus', name: 'Plus', efforts: ['medium', 'high'] },
    ],
  }),
  start(info, end) { jobs.push({ ...info, end, stopped: false }); },
  stop(id) { const j = jobs.find(v => v.id === id); if (j) j.stopped = true; },
  async stopAll() {},
};
new CursorSetting({ data: path.join(tmp, 'data') }).set(false);
const core = await startCore({
  launch: {
    apps: async () => ({
      claude: { registered: true, installed: true, route: 'claude-code' },
      chatgpt: { registered: true, installed: true, route: 'codex' },
    }),
    register: async () => ({ ok: false, output: '' }),
    open: () => false,
  },
  port: 0,
  data: path.join(tmp, 'data'),
  language: 'ko',
  pluginDirs: [path.join(root, 'packages')],
  watchCommand: 'aic-test watch',
  aiConnection: newAiConnection(),
  openScreen: () => true,
  background: runner,
  log: () => {},
  error: () => {},
});
const profile = path.join(tmp, 'profile');
const browser = spawn(
  browserPath,
  [
    '--headless=new',
    '--window-size=1600,1760',
    '--disable-gpu',
    '--no-first-run',
    '--disable-features=BackForwardCache',
    '--user-data-dir=' + profile,
    '--remote-debugging-port=0',
    'about:blank',
  ],
  { stdio: 'ignore' },
);
const http = async (p, body, key = core.keys.human) => {
  const res = await fetch(core.url + p, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return res.json();
};
const uuid = (n) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
/** AI 대화 하나의 흉내. 대화의 번호는 머리글로 싣는다. */
async function chat(name, extra, url = `${core.url}/mcp`) {
  const headers = {
    authorization: `Bearer ${core.keys.ai}`,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...extra,
  };
  let n = 0;
  const rpc = (method, params, note = false) =>
    fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', ...(note ? {} : { id: ++n }), method, params }),
    });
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
  stop.response = await fetch(`${core.url}/api/documents/${doc}/events?chat=${uuid(n)}`, {
    headers: { authorization: `Bearer ${core.keys.ai}` },
    signal: stop.signal,
  });
  return stop;
}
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
await new Promise((r) => {
  ws.onopen = r;
});
let seq = 0;
const waits = new Map();
const sessions = new Set();
const problems = [];
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const i = (seq += 1);
    waits.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
let theme = 'light';
const setTheme = async (value) => {
  theme = value;
  for (const s of [undefined, ...sessions])
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] }, s).catch(() => {});
  await sleep(300);
};
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) {
    waits.get(m.id)?.(m);
    waits.delete(m.id);
    return;
  }
  if (m.method === 'Target.attachedToTarget') {
    const s = m.params.sessionId;
    sessions.add(s);
    for (const x of ['Runtime.enable', 'Log.enable', 'Page.enable']) send(x, {}, s).catch(() => {});
    send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] }, s).catch(() => {});
    send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false }, s).catch(() => {});
  }
  if (m.method === 'Target.detachedFromTarget') sessions.delete(m.params.sessionId);
  if (m.method === 'Runtime.exceptionThrown')
    problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error')
    problems.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  // 검사의 코어는 사용 통계를 두지 않아 AIC 화면이 읽는 /api/usage-stats 가 404 다. 플러그인과 상관없다(카메라의 check 와 같다)
  if (
    m.method === 'Log.entryAdded' &&
    m.params.entry.level === 'error' &&
    !/favicon|\/api\/usage-stats$/.test(m.params.entry.url ?? '')
  )
    problems.push(`${m.params.entry.text}${m.params.entry.url ? ` (${m.params.entry.url})` : ''}`);
};
for (const x of ['Runtime.enable', 'Page.enable', 'Log.enable']) await send(x);
await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
const size = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });

async function waitFor(fn, what, ms = 15000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(100);
  }
  throw new Error(`기다리다 끝남: ${what}${last ? ` (${last.message})` : ''}`);
}
const main = async (expression) =>
  (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
/** 플러그인 화면 안에서 식을 셈한다. */
async function frame(expression) {
  for (const s of [undefined, ...sessions]) {
    let tree;
    try {
      tree = await send('Page.getFrameTree', {}, s);
    } catch {
      continue;
    }
    const frames = [];
    const walk = (n) => {
      frames.push(n.frame);
      for (const c of n.childFrames ?? []) walk(c);
    };
    walk(tree.frameTree);
    for (const f of frames.filter((x) => /\/plugin\/aic\.agent\/ui\//.test(x.url))) {
      try {
        const { executionContextId } = await send('Page.createIsolatedWorld', { frameId: f.id, worldName: 'check' }, s);
        const r = await send(
          'Runtime.evaluate',
          { expression, contextId: executionContextId, returnByValue: true, awaitPromise: true },
          s,
        );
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

const exists = (selector, host = false) =>
  waitFor(() => (host ? main : frame)(`!!document.querySelector(${JSON.stringify(selector)})`), selector);
async function click(selector, host = false, modifiers = 0) {
  const run = host ? main : frame;
  await exists(selector, host);
  const b = await run(
    `(async() => {const e=document.querySelector(${JSON.stringify(selector)});e.scrollIntoView({block:'nearest'});await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2,e.disabled,r.width,r.height];})()`,
  );
  assert.ok(b[3] > 0 && b[4] > 0 && !b[2], '누를 수 없음 ' + selector);
  const offset = host
    ? [0, 0]
    : await main(`(()=>{const r=document.getElementById('view').getBoundingClientRect();return [r.x,r.y]})()`);
  const at = { x: b[0] + offset[0], y: b[1] + offset[1] };
  if (!host) assert.equal(await main(`document.elementFromPoint(${at.x},${at.y})?.id`), 'view', selector);
  assert.ok(
    await run(`document.querySelector(${JSON.stringify(selector)}).contains(document.elementFromPoint(${b[0]},${b[1]}))`),
    '다른 요소가 가림 ' + selector,
  );
  // 브라우저가 캡처 뒤에 :hover를 잠시 없애는 경우가 있다. 실제 마우스 이벤트가 어디에 왔는지 확인한다.
  await run(`(() => {
    if (!window.noteMouse) {
      window.noteMouse = e => { window.mouseTarget = e.target };
      document.addEventListener('mousemove', window.noteMouse, true);
    }
    window.mouseTarget = null;
  })()`);
  let shift = 0;
  await waitFor(
    async () => {
      shift = 1 - shift;
      // 호스트가 끝낸 안내를 접거나 새 안내가 두 줄이 되면 iframe의 위치가 바뀐다.
      if (!host) {
        const origin = await main(`(()=>{const r=document.getElementById('view').getBoundingClientRect();return [r.x,r.y]})()`);
        const point = await run(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`);
        at.x = origin[0] + point[0];
        at.y = origin[1] + point[1];
      }
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + shift, y: at.y });
      return run(`document.querySelector(${JSON.stringify(selector)}).contains(window.mouseTarget)`);
    },
    '마우스가 대상에 닿음 ' + selector,
    5000,
  );
  for (const type of ['mousePressed', 'mouseReleased'])
    await send('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, modifiers, ...at });
  await sleep(160);
}
async function fill(sel, value, host = false, event = 'change') {
  await exists(sel, host);
  const ok = await (host ? main : frame)(
    `(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.value=${JSON.stringify(value)};if(e.value!==${JSON.stringify(value)})return false;e.dispatchEvent(new Event(${JSON.stringify(event)},{bubbles:true}));return true;})()`,
  );
  assert.ok(ok, '값을 넣을 수 없음 ' + sel);
  await sleep(100);
}
async function shot(name, onlyPlugin = false) {
  await sleep(240);
  const clip = onlyPlugin
    ? await main(`(()=>{const {x,y,width,height}=document.getElementById('view').getBoundingClientRect();return {x,y,width,height,scale:1}})()`)
    : undefined;
  // iframe은 화면 안에 있다. 화면 밖까지 캡처하면 Edge가 다음 클릭에 캡처 영역의 크기를 쓸 수 있다.
  const snap = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, clip });
  fs.writeFileSync(path.join(shots, 'agent-' + name + '.png'), Buffer.from(snap.data, 'base64'));
  console.log('확인함', name);
}
const visibleText = () => frame("document.getElementById('stage').innerText");
const shows = (value) => waitFor(async () => (await visibleText()).includes(value), value);
const onScreen = async () => {
  // 창 폭이 바뀐 뒤 ResizeObserver가 새 위치를 적용한 화면을 검사한다.
  const overflow = await frame(`(async()=>{
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    return [document.documentElement,...document.querySelectorAll('#board,#inspector,header,.ask,.desk,.flow,.group,.binding')]
      .filter(e=>e.scrollWidth>e.clientWidth+1)
      .map(e=>[e.id||e.className,e.clientWidth,e.scrollWidth]);
  })()`);
  assert.deepEqual(overflow, [], '가로 폭에 맞음 ' + JSON.stringify(overflow));
};
const closeRole = async () => {
  await click('[data-routine-action=close]', true);
  await waitFor(() => main('!document.querySelector("[data-routine-dialog]")'), '창 닫기');
};
try {
  const control = await chat('claude-code', { 'x-aic-chat': uuid(1) });
  const opened = await control('create_document', { title: '회사별 보고서', plugin: 'aic.agent' });
  assert.ok(opened.start, JSON.stringify(opened));
  const doc = (await http(`/api/starts/${encodeURIComponent(opened.start)}/choose`, { title: opened.title })).start.document;
  await watch(doc, 1);
  await control('join_work', { document: doc, name: '자료 조사' });
  const open = async (language = 'ko') => {
    await http('/api/settings/language', { language });
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: core.url + '/#key=' + core.keys.human });
    await exists('#stage header');
    await sleep(650);
  };
  await size(1400, 980);
  await open();
  await shot('01-empty');
  const current = async () => {
    const c = await http('/api/documents/' + doc + '/concept');
    return (c.withOthers ?? c.body).routines[0];
  };
  let n = 0;
  const apply = async (op, input) => {
    const revision = (await http('/api/documents/' + doc + '/instances')).latest;
    const out = await control('apply_operation', {
      document: doc,
      request_id: 'create' + ++n,
      base_revision: revision,
      steps: [{ op, input }],
      done: true,
    });
    assert.equal(out.ok, true, JSON.stringify(out));
  };
  const read = async () => String(await control('read_selection', { document: doc }));
  if (!process.env.AIC_ONLY_RUN) {
    const plan = makeRoutine('brief', 'ko');
    const ask = async (value) => {
      await fill('#ask', value, false, 'input');
      await click('#send');
      await waitFor(() => frame('document.querySelector("#ask").value===""'), '보내기 성공');
      const words = await read();
      assert.ok(words.includes(value), words);
      return words;
    };
    assert.match(await ask('회사마다 소식을 정리해 줘'), /empty AI Agents/);
    await apply('routine.add', { routine: plan });
    await shows('백그라운드 AI');
    await exists('#ask');
    await onScreen();
    await waitFor(
      () => frame('document.querySelector("#board").scrollHeight<=document.querySelector("#board").clientHeight+1'),
      '한 화면에 전체 흐름',
    );
    await sleep(3100);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
    await shot('02-example');
    assert.equal(await frame('document.querySelectorAll("input:not(#ask),textarea,select").length'), 0);
    const first = await current();
    await click('[data-key="step:find"]');
    await exists('.warning');
    await shot('02-selected');
    await exists('[data-mode=background] small');
    await waitFor(async () => (await read()).includes('Step find in perCompany'), '선택한 단계 읽기');
    await click('[data-key="step:check"]', false, 2);
    const two = await read();
    assert.match(two, /Step find in perCompany/);
    assert.match(two, /Step check in perCompany/);
    assert.equal(await frame('document.querySelectorAll("#board .tool").length'), 0, '도구 설명은 선택한 책상에서만 표시');
    await click('[data-key="role:role1"]');
    await click('[data-key="tool:role1:webSearch"]');
    await shows('선택해도 권한이 부여되지 않습니다.');
    await fill('#ask', '웹 검색 없이 기존 자료로도 가능해?', false, 'input');
    await frame(`document.getElementById('ask').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}))`);
    assert.equal(await frame('document.getElementById("ask").value'), '웹 검색 없이 기존 자료로도 가능해?', '한글 조합 중 Enter는 보내지 않음');
    await shot('03-tool');
    assert.match(await ask('웹 검색 없이 기존 자료로도 가능해?'), /proposed webSearch/);
    await click('[data-key="role:role2"]');
    await click('[data-mode=background]');
    await exists('.warning');
    await shows('함께 허락');
    await click('[data-mode=new]');
    await exists('[data-mode=new][aria-pressed=true]');
    await exists('[data-mode=existing] small');
    await shot('03-preference');
    await click('#send');
    await waitFor(async () => (await read()).includes('이 방식이 적합할까요?'), '희망하는 방식을 검토할 때 화면에 보인 질문을 그대로 보냄');
    await click('[data-key="step:check"]');
    await click('[data-mode=new]');
    assert.match(await ask('새 창으로 맡기는 게 더 좋을까?'), /Preference to consider: new/);
    assert.deepEqual(await current(), first, '선택이나 질문만으로는 설계를 바꾸지 않는다');
    await click('[data-key="step:check"]');
    await click('[data-mode=existing]');
    const request = await ask('기존 대화창을 유지하고 Claude Code에 맡겨 줘');
    assert.match(request, /Preference to consider: existing/);
    await apply('role.assign', { id: first.id, role: 'role2', ai: { mode: 'existing', engine: 'claude' } });
    await waitFor(() => frame('!document.querySelector("#stage").innerText.includes("Codex")'), 'AI가 바꾼 프로그램');
    await click('[data-key="step:check"]');
    await click('[data-assign=role2]');
    await exists('[data-routine-chat]', true);
    const ref = await main("document.querySelector('[data-routine-chat]').options[1]?.value");
    assert.ok(ref);
    await fill('[data-routine-chat]', ref, true);
    assert.ok((await main("document.querySelector('[data-routine-dialog]').innerText")).includes('회사, 소식 찾기'));
    assert.equal(await main("!!document.querySelector('[data-routine-dialog] input[type=checkbox]')"), false);
    await shot('04-chat');
    await click('[data-routine-action=choose]', true);
    await shows('자료 조사');
    await click('[data-key="step:write"]');
    await click('[data-assign=role3]');
    await click('[data-routine-action=open]', true);
    await exists('[data-routine-line]', true);
    const line = await main("document.querySelector('[data-routine-line]').value");
    const code = /routine_link "([^"]+)"/.exec(line)?.[1];
    assert.ok(code);
    assert.doesNotMatch(line, /회사별|소식 쓰기|가온전자/);
    const fresh = await chat('claude-code', { 'x-aic-chat': uuid(2) });
    await watch(doc, 2);
    const joined = await fresh('join_work', { document: doc, name: '보고서 작성', routine_link: code });
    assert.equal(joined.ok, true, JSON.stringify(joined));
    await exists('[data-routine-current]', true);
    assert.match(await main("document.querySelector('[data-routine-current]').textContent"), /보고서 작성/);
    await closeRole();
    await open();
    await shows('회사별 소식 정리');
    assert.equal(await frame("document.querySelectorAll('.connection.selected').length"), 2);
    await shows('보고서 작성');
    await shows('자료 조사');
    await sleep(3100);
    await shot('05-roles');
    await setTheme('dark');
    await shot('06-dark');
    await size(390, 844);
    await onScreen();
    await shot('07-small');
    assert.ok(
      await frame('[...document.querySelectorAll(".desk")].every(e=>e.clientHeight>=80 && e.querySelector(".robot"))'),
      '휴대폰에서 책상과 AI를 축소하지 않는다',
    );
    await click('[data-key="step:find"]');
    await exists('#inspector [data-mode=background] small');
    await click('[data-mode=new]');
    await exists('#inspector [data-mode=new][aria-pressed=true]');
    await click('[data-mode=background]');
    await exists('#inspector .warning');
    await onScreen();
    await shot('08-small-role');
    await setTheme('light');
    await size(1400, 980);
    await open('en');
    await exists('.method[title="Existing chat"]');
    await onScreen();
    await shot('09-English');
    await click('[data-fold=perCompany]');
    await exists('[data-fold=perCompany][aria-expanded=false]');
    await click('[data-fold=perCompany]');
    await click('[data-variables]');
    await click('[data-key="var:회사들"]');
    await shows('가온전자');
    await click('[data-variables]');
    const next = makeRoutine('brief', 'en');
    const loop = makeLoop(next);
    const keep = addRole(next, 'record', 'en');
    loop.inside = [next.steps[0]];
    loop.laps = 2;
    next.steps = [
      {
        key: 'scope',
        do: 'if',
        title: 'Have companies?',
        when: [{ var: 'companies', is: 'filled' }],
        then: [loop],
        else: [{ key: 'nothing', do: 'end', why: 'No companies' }],
      },
      task(next, keep, 'en'),
    ];
    await apply('routine.update', { id: first.id, routine: next });
    await shows('Have companies?');
    await click('[data-key="step:' + loop.key + '"]');
    await exists('[data-mode=background]');
    await click('[data-key="condition:' + loop.key + ':c1"]');
    await onScreen();
    await shot('10-nested');
    assert.ok(await frame('(()=>{const b=document.querySelector("#board");return b.scrollHeight>b.clientHeight})()'), '긴 설계에서 세로 스크롤 가능');
    assert.match(await read(), /finish condition c1/);
    await click('[data-key="step:' + next.steps[1].key + '"]');
    await click('[data-key="tool:' + keep.key + ':save"]');
    assert.match(await read(), /proposed save/);
    assert.equal(await frame('document.querySelectorAll("input:not(#ask),textarea,select").length'), 0);
    // 사용자 확인 전인 창은 이전 화면과 함께 닫혀야 한다. 새 화면에서는 다시 질문할 수 있다.
    await click('[data-key="step:check"]');
    await click('[data-assign=role2]');
    await exists('[data-routine-chat]', true);
    await main("(()=>{const view=document.getElementById('view');view.src=view.src;})()");
    await waitFor(() => main('!document.querySelector("[data-routine-dialog]")'), '설계창을 다시 불러올 때 이전 연결 창 닫기');
    await exists('#ask');
    await click('[data-key="step:find"]');
    await waitFor(async () => (await read()).includes('Step find in perCompany'), '새 화면에서 선택한 단계 읽기');
    // 시안과 같은 병렬, 조건, 반복을 실제 플러그인의 설계 데이터로 그린다.
    await size(1480, 1570);
    await open();
    const news = makeDeskRoutine('brief');
    const update = (routine) => apply('routine.update', { id: first.id, routine });
    await update(news);
    await exists('[data-key="step:verify"]');
    await onScreen();
    await waitFor(() => frame('document.querySelectorAll(".desk .robot").length===11'), '11개 역할');
    assert.equal(await frame('new Set([...document.querySelectorAll(".desk-note")].map(e=>e.textContent)).size'), 11);
    const desks = () => frame(`[...document.querySelectorAll(".desk")].map(n=>{
      const r=n.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height};
    })`);
    const original = await desks();
    assert.equal(original[0].y, original[2].y);
    assert.equal(original[6].y, original[7].y);
    assert.ok(original[1].x-original[0].x-original[0].w >= 55, '책상 사이의 수평 간격');
    assert.ok(original[3].y-original[0].y-original[0].h >= 78, '책상 사이의 수직 간격');
    await frame('document.querySelector("#board").scrollTop=0');
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
    await shot('11-desks', true);
    await size(1400, 980);
    await onScreen();
    await click('[data-key="step:mismatch"]');
    assert.match(await read(), /Step mismatch in perCompany/);
    await click('[data-key="step:verify"]');
    await exists('#inspector .warning');
    await exists('#inspector [data-key="tool:role7:webFetch"]');
    await shot('12-desk-selected', true);
    await click('[data-key="role:role7"]');
    assert.match(await read(), /role7/);
    await click('.picked');
    await setTheme('dark');
    await size(1480, 1570);
    await onScreen();
    await frame('document.querySelector("#board").scrollTop=0');
    await shot('13-desks-dark', true);
    await setTheme('light');
    await size(390, 844);
    await onScreen();
    const stacked = await desks();
    assert.ok(stacked[0].y < stacked[1].y && stacked[1].y < stacked[2].y, '작은 화면에서 세로로 배치');
    await shot('14-mobile-top', true);
    await click('[data-key="step:verify"]');
    await exists('#inspector .warning');
    await onScreen();
    assert.ok(
      await frame(`(()=>{const r=document.querySelector('[data-desk="verify"]').getBoundingClientRect();
        const b=document.querySelector('#board').getBoundingClientRect();return r.top>=b.top && r.bottom+12<=b.bottom})()`),
      '좁은 화면에서 선택한 책상과 다리가 상세 정보에 가리지 않는다',
    );
    await shot('14-mobile-branch', true);
    await click('[data-mode=background]');
    await onScreen();
    assert.ok(
      await frame(`(()=>{const r=document.querySelector('#inspector .warning').getBoundingClientRect();
        const b=document.querySelector('#inspector').getBoundingClientRect();return r.top>=b.top && r.bottom<=b.bottom})()`),
      '좁은 화면에서도 백그라운드 AI를 고르면 권한 안내가 전부 보인다',
    );
    await shot('14-mobile-warning', true);
    await click('.picked');
    await size(320, 720);
    await onScreen();
    await size(390, 844);
    await onScreen();
    await click('[data-key="step:save"]');
    await exists('#inspector [data-key="tool:role11:save"]');
    await onScreen();
    await shot('14-mobile-bottom', true);
    await click('.picked');
    await size(1400, 980);
    const long = makeRoutine('brief', 'ko');
    const inside = long.steps[0].inside;
    long.steps[0].inside = Array.from({ length: 30 }, (_, i) => ({
      ...inside[i % 3], key: 'job' + i, title: (i + 1) + '번째 작업', uses: ['회사'],
    }));
    await update(long);
    await exists('[data-key="step:job29"]');
    await onScreen();
    assert.equal((await desks()).length, 30, '단계가 많아도 반복을 자동으로 접지 않는다');
    assert.ok((await desks()).every(d => d.w === original[0].w && d.h === original[0].h), '단계 수에 따라 책상을 줄이지 않는다');
    const scroll = () => frame('document.querySelector("#board").scrollTop');
    await frame('document.querySelector("#board").scrollTop=0');
    await shot('15-long-top', true);
    const wheel = await main(`(()=>{const r=document.getElementById('view').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    const dock = () => frame(`[document.querySelector("header"),document.querySelector("#ask")].map(n=>n.getBoundingClientRect().y)`);
    const initialDock = await dock();
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...wheel, deltaX: 0, deltaY: 470 });
    await waitFor(async () => (await scroll()) > 200, '마우스 휠로 순서도 스크롤');
    assert.deepEqual(await dock(), initialDock, '스크롤 중 제목과 질문칸 고정');
    await click('[data-key="step:job29"]');
    assert.match(await read(), /Step job29 in perCompany/);
    assert.ok(await scroll() > 600, '마지막 책상까지 세로 스크롤');
    await shot('16-last-desk', true);
    const atBottom = await scroll();
    await click('[data-mode=existing]');
    assert.ok(await scroll() >= atBottom - 5, '같은 역할에서 방식 선택 후 스크롤 유지');
    await shot('16-long-bottom', true);
    await click('.picked');
    await click('[data-desk="job29"] .agent');
    assert.equal(await frame("document.activeElement.closest('[data-desk]')?.dataset.desk"), 'job29', '같은 담당 AI의 첫 책상으로 이동하지 않는다');
    await click('.picked');
    await click('[data-key="step:job0"]');
    assert.match(await read(), /Step job0 in perCompany/);
  }
  assert.equal(jobs.length, 0, '설계 중 AI가 실행되지 않아야 한다');
  await checkExecution({ current, apply, open, read });
  assert.deepEqual(problems, []);
} catch (e) {
  console.error(e.stack);
  console.error(problems.map((s) => s.slice(0, 250)));
  console.error((await frame('document.body.innerText').catch(() => ''))?.slice(-850));
  console.error(await main("document.querySelector('dialog[open]')?.innerText?.slice(-350)"));
  await shot('failed').catch(() => {});
  process.exitCode = 1;
} finally {
  for (const stop of watches) stop.abort();
  await Promise.race([send('Browser.close').catch(() => {}), sleep(1200)]);
  ws.close();
  if (browser.exitCode === null) browser.kill();
  await core.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 });
}

async function checkExecution({ current, apply, open, read }) {
  const reports = fs.realpathSync.native(fs.mkdtempSync(path.join(tmp, 'reports-')));
  const news = makeDeskRoutine('brief');
  for (const r of news.roles) if (r.ai) r.ai.mode = 'background';
  const prior = await current();
  if (prior) await apply('routine.update', { id: prior.id, routine: news });
  else await apply('routine.add', { routine: news });
  await size(1480, 1570);
  await open();
  await exists('[data-desk=verify]');
  const visible = (key, state) => exists(`[data-desk="${key}"][data-state="${state}"]`);
  const confirm = async action => {
    await click('[data-run-action=' + action + ']', true);
    await waitFor(() => main('!document.querySelector("[data-routine-dialog]")'), '실행 승인 창 닫힘');
  };
  const next = async i => {
    await waitFor(() => !!jobs[i], '호출 ' + (i + 1));
    return jobs[i];
  };
  const results = {
    '공시 수집': '생산 라인 증설 공시 2건을 찾았습니다.',
    '기사 수집': '월 생산량을 다룬 기사 8건을 모았습니다.',
    '지난주 자료 확인': '지난주 월 생산량은 4만 장이었습니다.',
    '중복 보도 정리': '중복 보도 5건을 빼고 기사 3건을 남겼습니다.',
    '출처 대조': '기사 3건의 근거를 공시 2건에서 확인했습니다.',
    '수치 검증': '공시는 월 4만 장, 기사는 6만 장으로 수치가 다릅니다.',
    '원문 재확인': '현재 월 4만 장에서 6만 장으로 늘릴 계획입니다.',
    '기존 근거 확정': '월 4만 장으로 일치합니다.',
    '기사 초안 작성': '생산량과 증설 계획을 세 문장으로 썼습니다.',
    '최종 검토': '수치와 날짜, 출처 2개를 확인했습니다.',
    '보고서 저장': '주간 브리핑을 파일로 저장했습니다.',
  };
  let n = 0;
  const finish = async (company, different = true) => {
    const job = await next(n++);
    assert.equal(job.stopped, false);
    const { role } = JSON.parse(job.prompt.split('\n').at(-1));
    const summary = results[role];
    assert.ok(summary, role);
    const call = await chat('claude-code', { authorization: 'Bearer ' + job.ticket }, job.url);
    const output = company + ' 보고서입니다. ' + summary + ' 자세한 검토 내용은 본문에만 표시합니다.';
    const sets = role === '수치 검증' ? { 재확인필요: different }
      : ['원문 재확인', '기존 근거 확정'].includes(role) ? { 검증자료: summary } : undefined;
    if (role === '보고서 저장') {
      const file = await call('save_file', { title: company, text: output });
      assert.ok(file.name?.endsWith('.md'), JSON.stringify(file));
    }
    const done = await call('submit_result', { result: JSON.stringify({ status: 'done', output, summary, sets }) });
    assert.ok(done.ok, JSON.stringify(done));
    job.end({ cause: null, note: '' });
    return role;
  };

  await click('[data-run=start]');
  await exists('[data-run-action=start]:disabled', true);
  const localInfo = () => main('document.querySelector(".run-local").innerText');
  assert.match(await localInfo(), /이 컴퓨터에 파일로 저장/);
  assert.match(await localInfo(), /AiAkiv.*자동으로.*오래전/);
  assert.doesNotMatch(await localInfo(), /프로젝트 키|작업 폴더|aiakiv bind/);
  await shot('17-run-review');
  await click('.run-ak .run-show', true);
  await exists('.run-ak[open]', true);
  assert.match(await localInfo(), /프로젝트 키로 연결/);
  assert.match(await localInfo(), /작업 폴더로 연결/);
  assert.match(await localInfo(), /npx aiakiv bind/);
  assert.match(await localInfo(), /태그가 모두 맞는/);
  assert.equal(await main('document.querySelectorAll(".run-ak input,.run-ak select").length'), 0);
  assert.deepEqual(await main('Array.from(document.querySelectorAll(".run-ak a"),a=>a.href)'), [
    'https://app.aiakiv.com/app/?view=project.keys', 'https://www.aiakiv.com/docs/folder-binding',
  ]);
  await shot('17-memory-help');
  await click('.run-ak .run-hide', true);
  assert.doesNotMatch(await localInfo(), /프로젝트 키|작업 폴더|aiakiv bind/);
  assert.equal(await main('document.querySelectorAll("[data-run-role]").length'), 11);
  assert.equal(jobs.length, 0, '시작 승인 전에는 AI를 부르지 않는다');
  await click('[data-run-role="role7"] summary', true);
  await click('[data-permission-fetch="원문 재확인"]', true);
  await click('[data-run-action=required]', true);
  await click('[data-permission-save="보고서 저장"]', true);
  await fill('[data-permission-folder="보고서 저장"]', reports, true, 'input');
  await click('[data-permission-check="보고서 저장"]', true);
  await exists('[data-run-action=start]:enabled', true);
  await confirm('start');
  await visible('past', 'running');
  assert.equal(jobs.length, 3);
  assert.equal(await frame('document.querySelectorAll(".desk.state-running").length'), 3);
  await onScreen();
  await shot('18-running', true);
  await fill('#ask', '어느 수치가 맞을까요?', false, 'input');
  for (const company of news.vars[0].first.slice(0, 2))
    for (let j = 0; j < 10; j++) await finish(company, false);
  assert.equal(fs.readdirSync(reports).filter(f => f.endsWith('.md')).length, 2);
  for (let j = 0; j < 6; j++) await finish('가온반도체');
  const blocked = await next(n++);
  assert.equal(JSON.parse(blocked.prompt.split('\n').at(-1)).role, '원문 재확인');
  blocked.end({ cause: 'permission', note: 'WebFetch' });
  await visible('verify', 'paused');
  await visible('confirm', 'skipped');
  await visible('save', 'pending');
  await shows('가온반도체');
  assert.equal(await frame('document.getElementById("ask").value'), '어느 수치가 맞을까요?');
  assert.equal(await frame('document.querySelector("[data-desk=numbers] .desk-note").textContent'), results['수치 검증']);
  await fill('#ask', '', false, 'input');
  await onScreen();
  await shot('19-paused', true);
  await size(390, 844);
  await onScreen();
  await click('button.now');
  await exists('#inspector .task-result.state-paused');
  await onScreen();
  assert.ok(await frame(`(()=>{const r=document.querySelector('[data-desk="verify"]').getBoundingClientRect();
    const b=document.querySelector('#board').getBoundingClientRect();return r.top>=b.top && r.bottom+10<=b.bottom})()`),
    '실행 중에도 모바일에서 선택한 책상과 요약이 전부 보인다');
  assert.ok(await frame('document.querySelector(".meter").clientWidth>0'));
  assert.ok(await frame(`(() => {
    const send = document.querySelector('#send');
    return send.dataset.brief === '요약 포함' &&
      getComputedStyle(send, '::after').content.includes('요약 포함') &&
      !document.querySelector('.task-result').innerText.includes('WebFetch');
  })()`), '작은 화면에서도 보내는 내용을 표시하고 내부 도구 이름을 반복하지 않는다');
  await shot('19-mobile', true);
  await click('.picked');
  await size(1400, 980);
  await click('button.now');
  await exists('#inspector .task-result.state-paused');
  await exists('#inspector [data-run=change]');
  await onScreen();
  await shot('20-reason', true);
  await click('[data-run=change]');
  await exists('[data-run-role=role7] select', true);
  await exists('[data-run-action=start]:disabled', true);
  await click('[data-routine-dialog] header button', true);
  await click('[data-run=retry]');
  await exists('[data-run-action=start]:enabled', true);
  await confirm('start');
  assert.equal(await finish('가온반도체'), '원문 재확인', '앞선 역할은 다시 실행하지 않는다');
  await visible('write', 'running');
  // 일시 중지한 단계의 선택을 유지하며 같은 자리에서 결과가 갱신된다.
  await exists('.task-result .full-output');
  await exists('#send[data-brief]');
  assert.ok(await frame('document.querySelector("#send").title.includes("'+results["원문 재확인"]+'")'));
  await shows('자세한 검토 내용');
  await onScreen();
  await shot('21-result', true);
  await click('[data-key="step:filings"]');
  await fill('select.lap-results', '0');
  await shows('다온전자 보고서입니다.');
  await fill('select.lap-results', '1');
  await shows('이음소재 보고서입니다.');
  await fill('select.lap-results', '');
  await shows('가온반도체 보고서입니다.');
  await click('[data-run=stop]');
  await confirm('stop');
  await visible('write', 'stopped');
  assert.ok(jobs[n].stopped);
  assert.equal(jobs.length, n + 1);
  assert.equal(fs.readdirSync(reports).filter(f => f.endsWith('.md')).length, 2);
  const small = makeRoutine('brief', 'ko');
  small.vars[0].first = ['새빛장비'];
  small.vars.push({ name: '마지막확인일', type: 'text', first: '2026-12-17', keep: true });
  small.steps[0].inside[0].uses.push('마지막확인일');
  small.steps[0].inside[2].sets = ['마지막확인일'];
  small.steps[0].laps = 11;
  for (const r of small.roles) if (r.ai) r.ai.mode = 'background';
  await apply('routine.update', { id: (await current()).id, routine: small });
  await exists('[data-desk=find]');
  await exists('select.runs option:nth-child(2)');
  const past = await frame('document.querySelector("select.runs").options[1].value');
  await fill('select.runs', past);
  await visible('write', 'stopped');
  await click('[data-key="step:filings"]');
  await fill('select.lap-results', '0');
  await shows('다온전자 보고서입니다.');
  await click('header .run-action');
  await exists('[data-desk=find]');
  await exists('[data-run=start]');
  await click('[data-run=start]');
  await click('[data-run-action=start]', true);
  assert.equal(jobs.length, n + 1, '반복이 많으면 다시 확인한다');
  await confirm('start');
  n++;
  for (const [k, summary] of [
    ['find', '신규 장비 출시를 다룬 기사 4건을 찾았습니다.'],
    ['check', '제조사 공지와 출시일이 같은 기사 2건을 골랐습니다.'],
    ['write', '출시 소식과 원문 주소를 세 문장으로 정리했습니다.'],
  ]) {
    const j = await next(n++);
    const call = await chat('claude-code', { authorization: 'Bearer ' + j.ticket }, j.url);
    const output = '새빛장비의 주간 소식입니다. ' + summary;
    const handoff = {
      find: '다음 조사에서는 제조사의 후속 공지를 먼저 확인합니다.',
      check: '지난번에는 제조사 공지와 같은 날짜의 기사만 남겼습니다.',
      write: '다음 주에는 판매 일정이 확정됐는지 확인합니다.',
    }[k];
    const sets = k === 'write' ? { 마지막확인일: '2026-12-24' } : undefined;
    assert.ok((await call('submit_result', { result: JSON.stringify({ status: 'done', output, summary, handoff, sets }) })).ok);
    j.end({ cause: null, note: '' });
    await visible(k, 'done');
  }
  await exists('.run-line.state-done');
  await click('[data-desk=write] .desk-note');
  await shows('새빛장비의 주간 소식입니다.');
  await onScreen();
  await shot('22-completed', true);
  assert.ok(!(await read()).includes('주간 소식입니다.'), '선택만 하면 실제 결과를 보내지 않는다');
  await fill('#ask', '이 요약에서 출처가 빠졌나요?', false, 'input');
  await shows('요약과 함께 보내기');
  await click('#send');
  await waitFor(() => frame('document.querySelector("#ask").value===""'), '실행한 책상에 대한 질문 전송');
  const answer = await read();
  assert.match(answer, /출시 소식과 원문 주소를 세 문장으로 정리했습니다/);
  assert.doesNotMatch(answer, /새빛장비의 주간 소식입니다|판매 일정이 확정/);
  await click('[data-desk=check] .byline');
  assert.equal(await frame("document.activeElement.closest('[data-key]')?.dataset.key"), 'role:role2');
  await size(390, 844);
  await onScreen();
  await click('[data-run=start]');
  await exists('.run-local', true);
  assert.match(await localInfo(), /작업 메모 3개와 저장한 값 1개/);
  assert.doesNotMatch(await localInfo(), /후속 공지/);
  await click('.run-ak .run-show', true);
  await shot('23-memory-mobile');
  assert.deepEqual(await main(`[...document.querySelectorAll('[data-routine-dialog],.run-local,.run-ak')].filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>e.className)`), []);
  await click('.run-ak .run-hide', true);
  await size(1300, 1060);
  await click('[data-run-detail="local:notes"] summary', true);
  await exists('.run-notes > div', true);
  assert.match(await localInfo(), /후속 공지/);
  assert.match(await localInfo(), /판매 일정이 확정/);
  await shot('23-memory-preview');
  const preview = () => main('document.querySelector(".run-values").textContent');
  assert.match(await preview(), /마지막확인일\s+2026-12-24/);
  await click('[data-run-fresh]', true);
  assert.match(await preview(), /마지막확인일\s+2026-12-17/);
  await click('[data-run-fresh]', true);
  assert.match(await preview(), /마지막확인일\s+2026-12-24/);
  await click('[data-run-fresh]', true);
  await click('[data-run-action=start]', true);
  assert.match(await localInfo(), /이전 내용 없이/);
  await confirm('start');
  const fresh = await next(n++);
  const freshData = JSON.parse(fresh.prompt.split('\n').at(-1));
  assert.equal(freshData.previousWork, undefined);
  assert.equal(freshData.inputs.마지막확인일, '2026-12-17');
  await click('[data-run=stop]');
  await confirm('stop');
  await visible('find', 'stopped');
  assert.ok(fresh.stopped);
}
