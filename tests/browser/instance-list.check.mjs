// 왼쪽 "이 작업의 화면" 목록의 줄마다 플러그인 아이콘과 플러그인 이름이 보이는지(rawdev 2026-11-29 "플러그인이 많아지니 헷갈려")와
// 화면 지우기와 되살리기(032 41.5절, [지우기] 확인 창, 지운 화면 칸, [되살리기], 지금 고치는 화면과 마지막 화면에 [지우기] 가 없는 것),
// AI 가 끝내지 않은 생성이 있는 화면의 두 번째 확인 창(41.9절 5번), 목록의 너비를 끌어 바꾸는 손잡이(rawdev 2026-11-30), 화면 그룹과 보관
// 작업(032 43절: [새 그룹], [그룹] 메뉴와 끌어 놓기, 그룹 접기, AI 가 제안한 그룹의 [확정], 그룹 차례, [고르기] 띠의 여러 화면 지우기, 보관 작업으로
// 옮기기의 확인 창, 작업 목록의 보관 작업), 폴더 나무(instances-and-switching.md 8절 6번: 그룹 안의 새 그룹, 5단계, 들여쓰기, 경로로 보이는 메뉴,
// 접은 그룹 아래의 길, 그룹을 끌어 다른 그룹 안으로, 자기 안쪽으로 놓은 거절, 맨 위로, [풀기])를 실제 브라우저로 본다. npm test 에는 넣지 않는다.
//   node tests/browser/instance-list.check.mjs
// 빈 데이터 폴더로 코어(소스)를 켜고 aic.story 작업에 aic.mindmap 인스턴스를 더한 뒤, 작업을 바로 연 화면(처음 화면의 플러그인 목록을
// 아직 읽지 않은 화면)에서 줄마다 아이콘과 플러그인 이름이 나오는지, 지금 고치는 줄에 그 표시가 남는지, 플러그인 목록에 없는 package 는
// package 이름과 첫 글자로 보이는지, 좁은 창에서 넘치지 않는지 본다. Edge 나 Chrome 이 필요하다. 포트는 AIC_PORT(기본 4471)와 그다음
// 번호(브라우저 조종)를 쓴다. 화면 사진은 AIC_SHOTS 폴더(없으면 임시 폴더 아래 aic-instance-list-shots-*)에 남긴다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.AIC_PORT ?? 4471);
const DEBUG = PORT + 1;
const U = `http://127.0.0.1:${PORT}`;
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-instance-list-'));
const data = path.join(tmp, 'data');
// 화면 사진은 끝난 뒤에도 남긴다(임시 데이터 폴더는 지운다)
const shots = process.env.AIC_SHOTS ?? fs.mkdtempSync(path.join(os.tmpdir(), 'aic-instance-list-shots-'));
fs.mkdirSync(shots, { recursive: true });
// 화면의 글은 한국어로 본다(이 컴퓨터의 언어와 상관없이)
const core = spawn(process.execPath, ['--import', 'tsx', 'packages/core/src/main.ts', '--port', String(PORT), '--data', data], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, AIC_NO_BROWSER: '1', AIC_LANG: process.env.AIC_CHECK_LANG ?? 'ko' } });
core.stdout.resume();
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, '--window-size=1300,900', 'about:blank'], { stdio: 'ignore' });

let exitCode = 0;
const results = [];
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

async function finish() {
  // Windows 에서는 kill 만으로 브라우저가 남아 다음 실행이 같은 포트의 옛 브라우저에 붙는다. 먼저 스스로 끄게 한다
  if (ws) await Promise.race([send('Browser.close').catch(() => undefined), sleep(1500)]);
  browser.kill();
  core.kill();
  setTimeout(() => {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      // 브라우저가 파일을 놓기 전이면 임시 폴더는 남는다
    }
    process.exit(exitCode);
  }, 500);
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
    await sleep(80);
  }
  throw new Error(`기다리다 끝남: ${what}${last ? ` (${last.message})` : ''}`);
}

async function hostEval(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(r.data, 'base64'));
}
async function step(name, fn) {
  try {
    await fn();
    results.push(`통과  ${name}`);
    console.log(`통과  ${name}`);
  } catch (e) {
    exitCode = 1;
    results.push(`실패  ${name}: ${e.message}`);
    console.log(`실패  ${name}: ${e.message}`);
    await shot(`실패-${results.length}`).catch(() => {});
  }
}

/** 목록의 줄마다 [아이콘 종류, 아이콘 주소나 글자, 이름 줄, 아래 글]. 아이콘이 img 면 다 읽혔을 때까지 본다. */
const rows = () =>
  hostEval(`[...document.querySelectorAll('#switchMenu button[data-instance]')].map((b) => {
    const icon = b.querySelector('.kind-icon');
    return [icon?.tagName === 'IMG' ? 'img' : icon?.classList.contains('letter') ? 'letter' : 'none', icon?.tagName === 'IMG' ? (icon.complete && icon.naturalWidth > 0 ? icon.getAttribute('src') : 'loading') : icon?.textContent ?? '', b.querySelector('.name')?.textContent, b.querySelector('.kind')?.textContent];
  })`);

try {
  await waitFor(() => fs.existsSync(path.join(data, 'keys.json')) && fs.existsSync(path.join(data, 'mcp.json')), '코어', 60000);
  await waitFor(async () => (await fetch(`${U}/`)).ok, '코어 응답', 15000);
  const keys = JSON.parse(fs.readFileSync(path.join(data, 'keys.json'), 'utf8'));
  const api = async (p, body) => {
    const res = await fetch(`${U}${p}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${keys.human}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return res.json();
  };
  let mcpSession = null;
  let mcpId = 0;
  /** AI 키로 MCP 도구를 부른다. 처음 부를 때 세션을 연다. */
  const mcp = async (tool, args) => {
    const headers = { authorization: `Bearer ${keys.ai}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (!mcpSession) {
      const init = await fetch(`${U}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpId, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'instance-list-check', version: '1' } } }) });
      mcpSession = init.headers.get('mcp-session-id');
      await init.text();
      await (await fetch(`${U}/mcp`, { method: 'POST', headers: { ...headers, 'mcp-session-id': mcpSession }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) })).text();
    }
    const r = await fetch(`${U}/mcp`, { method: 'POST', headers: { ...headers, 'mcp-session-id': mcpSession }, body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpId, method: 'tools/call', params: { name: tool, arguments: args } }) });
    const j = await r.json();
    if (j.error) throw new Error(JSON.stringify(j.error));
    const text = j.result.content[0].text;
    // begin_generation 은 JSON 뒤에 재료 글이 이어진다. 앞의 JSON 만 읽는다
    const json = text.includes('\n\nMaterial text\n') ? text.slice(0, text.indexOf('\n\nMaterial text\n')) : text;
    return json.startsWith('{') ? JSON.parse(json) : text;
  };

  // 작업 하나를 만들고(AI 가 열고 사람이 고른 것처럼) 다른 플러그인의 인스턴스를 더한다. 화면은 열자마자 그 작업을 연다
  const opened = await mcp('create_document', { title: '화면 목록 확인', plugin: 'aic.story' });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const chosen = await api(`/api/starts/${encodeURIComponent(opened.start)}/choose`, { title: opened.title });
  assert.equal(chosen.ok, true, JSON.stringify(chosen));
  const doc = chosen.start.document;
  const added = await mcp('add_instance', { document: doc, request_id: 'ai-add-1', base_revision: chosen.start.revision, package: 'aic.mindmap', title: '생각 정리' });
  assert.equal(added.ok, true, JSON.stringify(added));
  // 줄의 이름은 올린 플러그인의 title 이다. 시험이 이름을 미리 적지 않고 코어가 주는 것과 견준다
  const home = await api('/api/home');
  const titleOf = (pkg) => home.plugins.find((p) => p.package === pkg)?.title;
  assert.ok(titleOf('aic.story') && titleOf('aic.mindmap'), '두 플러그인이 코어에 있다');

  const list = await waitFor(async () => {
    const t = await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json();
    return t.find((x) => x.type === 'page') ? t : null;
  }, '브라우저', 15000);
  ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => {
    ws.onopen = r;
  });
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    }
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  };
  await send('Runtime.enable');
  await send('Page.enable');
  const WIDE = { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false };
  await send('Emulation.setDeviceMetricsOverride', WIDE);
  await send('Page.navigate', { url: `${U}/#key=${keys.human}` });
  await waitFor(() => hostEval(`document.getElementById('status').textContent !== '연결하는 중'`), '화면', 15000);
  await waitFor(() => hostEval(`document.getElementById('workTitle').textContent === '화면 목록 확인'`), '작업이 열림', 15000);
  await waitFor(() => hostEval(`document.querySelectorAll('#switchMenu button[data-instance]').length === 2`), '두 줄', 15000);

  await step('작업을 바로 열어도 줄마다 플러그인 아이콘과 플러그인 이름이 나오고, 지금 고치는 줄은 이름 뒤에 그 표시가 붙는다', async () => {
    const want = [
      ['img', '/plugin/aic.story/ui/icon.svg', 'Story List(p1)', `${titleOf('aic.story')}, 지금 고치는 중`],
      ['img', '/plugin/aic.mindmap/ui/icon.svg', '생각 정리(p2)', titleOf('aic.mindmap')],
    ];
    await waitFor(async () => JSON.stringify(await rows()) === JSON.stringify(want), `줄 ${JSON.stringify(want)}`).catch(async (e) => {
      throw new Error(`${e.message}, 지금: ${JSON.stringify(await rows())}`);
    });
    // 아이콘은 목록에서 작게 보인다
    const size = await hostEval(`(() => { const r = document.querySelector('#switchMenu .kind-icon').getBoundingClientRect(); return [r.width, r.height]; })()`);
    assert.deepEqual(size, [20, 20]);
    await shot('01-화면-목록');
  });

  await step('플러그인 목록에 없는 package 는 package 이름을 보이고 아이콘은 첫 글자다', async () => {
    // 플러그인 목록을 읽지 못한 것처럼 비우고, 다시 읽지 않게 한 뒤 다시 그린다
    await hostEval(`(() => { homeData = null; homeDataKey = null; homeSeq += 1; kindsAsked.add('aic.story'); kindsAsked.add('aic.mindmap'); renderInstances(); return true; })()`);
    assert.deepEqual(await rows(), [
      ['letter', 'A', 'Story List(p1)', 'aic.story, 지금 고치는 중'],
      ['letter', 'A', '생각 정리(p2)', 'aic.mindmap'],
    ]);
    await shot('02-목록에-없는-플러그인');
  });

  await step('목록에 없는 package 를 처음 만나면 플러그인 목록을 한 번 읽고, 늦게 읽어도 줄이 다시 그려져 이름과 아이콘이 나온다', async () => {
    // 화면 목록을 그리는 것만으로 읽기가 시작된다(시험이 loadHome 을 부르지 않는다)
    await hostEval(`(() => { kindsAsked.clear(); renderInstances(); return true; })()`);
    await waitFor(async () => (await rows()).every((r) => r[0] === 'img' && r[1] !== 'loading'), '아이콘');
    assert.deepEqual((await rows()).map((r) => r[3]), [`${titleOf('aic.story')}, 지금 고치는 중`, titleOf('aic.mindmap')]);
  });

  // 화면 지우기와 되살리기(032 41.5절)
  const coreInstances = async () => (await api(`/api/documents/${encodeURIComponent(doc)}/instances`)).instances;
  const coreActive = async (id) => (await coreInstances()).find((i) => i.id === id).active;
  const latest = async () => (await api(`/api/documents/${encodeURIComponent(doc)}/waiting`)).latest;
  const setActive = async (instance, active) => api(`/api/documents/${encodeURIComponent(doc)}/instance-active`, { requestId: `check-${instance}-${active}-${Date.now()}`, base: await latest(), instance, active });
  const trash = () => hostEval(`[...document.querySelectorAll('#switchMenu [data-remove-screen]')].map((b) => [b.dataset.removeScreen, b.getAttribute('aria-label'), Boolean(b.querySelector('svg'))])`);
  const removedRows = () =>
    hostEval(`[...document.querySelectorAll('#removedList .removed-row')].map((r) => {
      const icon = r.querySelector('.kind-icon');
      return [icon?.tagName === 'IMG' ? icon.getAttribute('src') : icon?.textContent ?? '', r.querySelector('.name')?.textContent, r.querySelector('.kind')?.textContent, [...r.querySelectorAll('button')].map((b) => b.textContent)];
    })`);
  const removedShown = () => hostEval(`!document.getElementById('removedScreens').hidden`);
  const dialogShown = () => hostEval(`!document.getElementById('dialog').hidden`);

  await step('지금 고치는 화면의 줄에는 [지우기] 가 없고 다른 화면의 줄에는 휴지통 아이콘의 [지우기] 가 있다. 지운 화면이 없으면 지운 화면 칸이 없다', async () => {
    assert.deepEqual(await trash(), [['p2', '생각 정리(p2) 화면 지우기', true]]);
    assert.equal(await removedShown(), false);
  });

  await step('[지우기] 는 확인 창을 띄우고, [취소] 를 누르면 지우지 않는다', async () => {
    await hostEval(`document.querySelector('[data-remove-screen="p2"]').click(), true`);
    await waitFor(dialogShown, '확인 창');
    assert.equal(await hostEval(`document.getElementById('dialogText').textContent`), "화면 '생각 정리' 을 지웁니다. 화면의 내용은 지워지지 않고 아래 '지운 화면' 에 남아 언제든 되살릴 수 있습니다");
    assert.deepEqual(await hostEval(`[document.getElementById('dialogOk').textContent, document.getElementById('dialogCancel').textContent]`), ['지우기', '취소']);
    await shot('04-지우기-확인-창');
    await hostEval(`document.getElementById('dialogCancel').click(), true`);
    await waitFor(async () => !(await dialogShown()), '확인 창 닫힘');
    await sleep(300);
    assert.equal(await coreActive('p2'), true);
    assert.deepEqual((await trash()).map((r) => r[0]), ['p2']);
  });

  await step('[지우기] 를 누르면 그 화면은 아래의 접힌 지운 화면 칸으로 가고, 남은 화면이 하나면 [지우기] 가 없다', async () => {
    await hostEval(`document.querySelector('[data-remove-screen="p2"]').click(), true`);
    await waitFor(dialogShown, '확인 창');
    await hostEval(`document.getElementById('dialogOk').click(), true`);
    await waitFor(removedShown, '지운 화면 칸');
    assert.equal(await coreActive('p2'), false);
    assert.deepEqual((await rows()).map((r) => r[2]), ['Story List(p1)']);
    // 지운 화면의 자리에 글(null 같은 것)이 남지 않는다
    assert.deepEqual(await hostEval(`[...document.getElementById('switchMenu').childNodes].map((c) => c.nodeType === 1 ? c.className : JSON.stringify(c.textContent))`), ['menu-row current']);
    assert.deepEqual(await trash(), [], '남은 화면은 지금 고치는 화면 하나뿐이다');
    assert.equal(await hostEval(`document.querySelector('#removedHead .removed-count').textContent`), '지운 화면 (1)');
    assert.equal(await hostEval(`document.querySelector('#removedHead [data-unlist-all]').textContent`), '모두 빼기');
    assert.equal(await hostEval(`document.getElementById('removedScreens').open`), false, '처음에는 접혀 있다');
    await hostEval(`document.getElementById('removedHead').click(), true`);
    await waitFor(async () => (await removedRows()).length === 1 && (await hostEval(`(() => { const i = document.querySelector('#removedList .kind-icon'); return i?.tagName !== 'IMG' || (i.complete && i.naturalWidth > 0); })()`)), '지운 화면의 줄');
    assert.deepEqual(await removedRows(), [['/plugin/aic.mindmap/ui/icon.svg', '생각 정리(p2)', titleOf('aic.mindmap'), ['보기', '되살리기', '']]]);
    // 줄의 [목록에서 빼기] 는 아이콘 버튼이다(instances-and-switching.md 9절)
    assert.equal(await hostEval(`Boolean(document.querySelector('#removedList [data-unlist-screen="p2"]'))`), true);
    await shot('05-지운-화면-칸');
  });

  await step('지운 화면의 [보기] 는 오른쪽 칸에서 읽기만 하며 연다. 숨겨 둔 칸을 열었으면 [닫기] 가 칸을 다시 숨긴다', async () => {
    const sideClosed = () => hostEval(`document.getElementById('side').classList.contains('closed')`);
    await hostEval(`setSideClosed(true), true`);
    await hostEval(`document.querySelector('[data-removed-view="p2"]').click(), true`);
    await waitFor(() => hostEval(`!document.getElementById('tabView').hidden && document.getElementById('viewHead').textContent.includes('생각 정리(p2)')`), '보기 탭');
    assert.equal(await hostEval(`Boolean(document.querySelector('#viewBody iframe'))`), true);
    assert.equal(await sideClosed(), false, '보기가 숨겨 둔 칸을 연다');
    await shot('06-지운-화면-보기');
    await hostEval(`document.querySelector('[data-close-view]').click(), true`);
    // rawdev 2026-12-07 "플러그인 보기 -> 닫기 -> 메모함/결과물 창이 남아 있음"
    await waitFor(sideClosed, '보기를 닫으면 칸이 다시 숨음');
    assert.equal(await hostEval(`document.getElementById('tabView').hidden`), true);
  });

  await step('[되살리기] 는 묻지 않고 되살린다. 화면은 목록으로 돌아오고 지운 화면 칸은 없어진다', async () => {
    await hostEval(`document.querySelector('[data-restore-screen="p2"]').click(), true`);
    await waitFor(async () => !(await removedShown()), '지운 화면 칸 없어짐');
    assert.equal(await dialogShown(), false);
    assert.equal(await coreActive('p2'), true);
    await waitFor(async () => (await rows()).length === 2, '두 줄');
    assert.deepEqual((await rows()).map((r) => r[2]), ['Story List(p1)', '생각 정리(p2)']);
    assert.deepEqual((await trash()).map((r) => r[0]), ['p2']);
  });

  await step('다른 사람이 지우면 알림으로 목록을 다시 그리고, 보던 [보기] 는 그대로 둔다', async () => {
    await hostEval(`document.querySelector('#switchMenu [data-view="p2"]').click(), true`);
    await waitFor(() => hostEval(`!document.getElementById('tabView').hidden && document.getElementById('viewHead').textContent.includes('생각 정리(p2)')`), '보기 탭');
    const out = await setActive('p2', false);
    assert.equal(out.ok, true, JSON.stringify(out));
    await waitFor(removedShown, '알림으로 지운 화면 칸');
    assert.deepEqual((await rows()).map((r) => r[2]), ['Story List(p1)']);
    assert.equal(await hostEval(`!document.getElementById('tabView').hidden && document.getElementById('viewHead').textContent.includes('생각 정리(p2)')`), true, '보기는 그대로다');
    const back = await setActive('p2', true);
    assert.equal(back.ok, true, JSON.stringify(back));
    await waitFor(async () => !(await removedShown()) && (await rows()).length === 2, '알림으로 되살아남');
    await hostEval(`document.querySelector('[data-close-view]').click(), true`);
  });

  // AI 의 지우기와 되살리기(rawdev 2026-12-12)
  await step('AI 가 지우면 "AI 가 고침" 표시가 있던 줄도 지운 화면 칸으로 가고, 보던 [보기] 는 그대로다. AI 가 되살리면 목록으로 돌아온다. 변경 목록의 요약은 화면의 언어이고 참여자가 AI 다', async () => {
    const mark = () => hostEval(`Boolean(document.querySelector('[data-ai-edited="p2"]'))`);
    const viewing = () => hostEval(`!document.getElementById('tabView').hidden && document.getElementById('viewHead').textContent.includes('생각 정리(p2)')`);
    const wrote = await mcp('apply_operation', { document: doc, request_id: 'ai-mark-1', base_revision: await latest(), instance: 'p2', steps: [{ op: 'node.add', input: { title: 'AI 의 생각' } }], done: true });
    assert.equal(wrote.ok, true, JSON.stringify(wrote));
    await waitFor(mark, '"AI 가 고침" 표시');
    const before = await latest();
    const gone = await mcp('remove_instance', { document: doc, request_id: 'ai-remove-1', base_revision: before, instances: ['p2'] });
    assert.equal(gone.ok, true, JSON.stringify(gone));
    await waitFor(removedShown, '알림으로 지운 화면 칸');
    assert.deepEqual([(await rows()).map((r) => r[2]), await mark()], [['Story List(p1)'], false]);
    const listed = await hostEval(`METHODS.readChanges({ since: ${JSON.stringify(before)} }).then((r) => r.newChanges.map((c) => [c.participant, c.summary]))`);
    assert.deepEqual(listed, [['ai-1', "화면 1개 지움: p2 '생각 정리'"]], JSON.stringify(listed));
    await shot('06-AI-가-지운-화면');
    const back = await mcp('restore_instance', { document: doc, request_id: 'ai-restore-1', base_revision: await latest(), instance: 'p2' });
    assert.equal(back.ok, true, JSON.stringify(back));
    await waitFor(async () => !(await removedShown()) && (await rows()).length === 2, '알림으로 되살아남');
    // 보기로 열어 둔 동안 지우고 되살려도 보기는 그대로다
    await hostEval(`document.querySelector('#switchMenu [data-view="p2"]').click(), true`);
    await waitFor(viewing, '보기 탭');
    assert.equal((await mcp('remove_instance', { document: doc, request_id: 'ai-remove-2', base_revision: await latest(), instances: ['p2'], done: true })).ok, true);
    await waitFor(removedShown, '보는 동안 지운 화면 칸');
    await sleep(300);
    assert.equal(await viewing(), true, '보기는 그대로다');
    assert.equal((await mcp('restore_instance', { document: doc, request_id: 'ai-restore-2', base_revision: await latest(), instance: 'p2', done: true })).ok, true);
    await waitFor(async () => !(await removedShown()) && (await rows()).length === 2, '다시 되살아남');
    await hostEval(`document.querySelector('[data-close-view]').click(), true`);
  });

  await step('코어가 거절하면 그 까닭을 상태 줄에 보인다', async () => {
    // 지금 고치는 화면에는 [지우기] 가 없으므로 화면의 보내는 함수를 직접 부른다
    await hostEval(`sendInstanceActive({ id: 'p1', title: 'Story List' }, false), true`);
    await waitFor(() => hostEval(`document.getElementById('status').textContent === '지금 고치는 화면은 지울 수 없습니다. 먼저 다른 화면으로 옮긴 뒤 지우세요' && document.getElementById('status').classList.contains('bad')`), '상태 줄');
    assert.equal(await coreActive('p1'), true);
  });

  // 끝나지 않은 생성을 닫고 지우기(032 41.9절 5번)
  const dialogText = () => hostEval(`document.getElementById('dialogText').textContent`);
  const SECOND = "AI 가 이 화면에서 시작하고 끝내지 않은 결과물 만들기가 1개 있습니다. 지우면 함께 닫히고, AI 는 그것을 끝낼 수 없습니다. 화면 'Story List' 을 지울까요?";
  let generation = null;
  let sceneId = null;
  await step('AI 가 시작하고 끝내지 않은 생성이 있으면 확인 창을 한 번 더 띄우고, [취소] 를 누르면 지우지 않는다', async () => {
    // AI 가 p1 에 장면을 쓰고 그 장면의 생성을 시작해 끝내지 않는다. 사람이 p2 로 옮겨 p1 에 [지우기] 가 생기게 한다
    const wrote = await mcp('apply_operation', { document: doc, request_id: 'ai-scene-1', base_revision: await latest(), steps: [{ op: 'row.add', as: '$s', input: { list: 'scene', lines: ['장면 하나'] } }], done: true });
    assert.equal(wrote.ok, true, JSON.stringify(wrote));
    sceneId = wrote.ids.$s;
    const begun = await mcp('begin_generation', { document: doc, request_id: 'ai-gen-1', base_revision: wrote.revision, scope: [sceneId], instance: 'p1', done: true });
    assert.equal(begun.ok, true, JSON.stringify(begun));
    generation = begun.generation;
    const moved = await api(`/api/documents/${encodeURIComponent(doc)}/switch`, { requestId: `check-switch-p2-${Date.now()}`, base: await latest(), to: 'p2' });
    assert.equal(moved.switched, true, JSON.stringify(moved));
    await waitFor(async () => JSON.stringify((await trash()).map((r) => r[0])) === '["p1"]', 'p1 의 [지우기]');

    await hostEval(`document.querySelector('[data-remove-screen="p1"]').click(), true`);
    await waitFor(dialogShown, '첫 확인 창');
    await hostEval(`document.getElementById('dialogOk').click(), true`);
    // 코어가 generation_open 으로 거절하면 상태 줄에 적지 않고 글을 바꿔 다시 묻는다
    await waitFor(async () => (await dialogShown()) && (await dialogText()) === SECOND, '두 번째 확인 창');
    assert.deepEqual(await hostEval(`[document.getElementById('dialogOk').textContent, document.getElementById('dialogCancel').textContent]`), ['지우기', '취소']);
    assert.equal(await hostEval(`document.getElementById('status').classList.contains('bad')`), false, '거절을 상태 줄에 적지 않는다');
    await shot('07-생성-닫기-확인-창');
    await hostEval(`document.getElementById('dialogCancel').click(), true`);
    await waitFor(async () => !(await dialogShown()), '확인 창 닫힘');
    await sleep(300);
    assert.equal(await coreActive('p1'), true);
    assert.equal(await removedShown(), false);
  });

  await step('두 번째 확인 창에서 [지우기] 를 누르면 생성을 함께 닫고 지운다. AI 는 닫힌 생성을 끝내지 못한다', async () => {
    await hostEval(`document.querySelector('[data-remove-screen="p1"]').click(), true`);
    await waitFor(dialogShown, '첫 확인 창');
    await hostEval(`document.getElementById('dialogOk').click(), true`);
    await waitFor(async () => (await dialogShown()) && (await dialogText()) === SECOND, '두 번째 확인 창');
    await hostEval(`document.getElementById('dialogOk').click(), true`);
    await waitFor(removedShown, '지운 화면 칸');
    assert.equal(await coreActive('p1'), false);
    const fin = await mcp('finish_generation', { document: doc, generation, body: `<<${sceneId}>>\n글` });
    assert.deepEqual([fin.ok, fin.reason], [false, 'generation_closed'], JSON.stringify(fin));
    // 되살리고 p1 로 돌아와 다음 단계는 처음과 같은 목록에서 본다
    await waitFor(() => hostEval(`Boolean(document.querySelector('[data-restore-screen="p1"]'))`), '[되살리기]');
    await hostEval(`document.querySelector('[data-restore-screen="p1"]').click(), true`);
    await waitFor(async () => !(await removedShown()), '되살아남');
    const back = await api(`/api/documents/${encodeURIComponent(doc)}/switch`, { requestId: `check-switch-p1-${Date.now()}`, base: await latest(), to: 'p1' });
    assert.equal(back.switched, true, JSON.stringify(back));
    await waitFor(async () => JSON.stringify((await trash()).map((r) => r[0])) === '["p2"]', 'p2 의 [지우기]');
  });

  // 코어의 요약은 AI 에게 가는 영어 글이라 화면은 값으로 고른 언어의 글을 만든다(999 4.2절, rawdev 2026-11-30)
  await step('이름을 바꾸면 상태 줄이 화면의 언어이고, 플러그인 화면에 주는 변경 목록의 요약도 화면의 언어다', async () => {
    const before = await latest();
    const title = await hostEval(`instancesState.instances.find((i) => i.id === 'p2').title`);
    // 상태 줄은 다시 그린 뒤 "기준 hN" 으로 바뀌므로 지나간 글을 모두 모은다
    await hostEval(`(() => { window.__statusSeen = []; const el = document.getElementById('status'); new MutationObserver(() => window.__statusSeen.push([el.textContent, el.classList.contains('bad')])).observe(el, { childList: true, characterData: true, subtree: true, attributes: true }); return true; })()`);
    await hostEval(`sendRename({ id: 'p2', title: ${JSON.stringify(title)} }, '새 이름 화면'), true`);
    const want = `화면 이름을 바꿨습니다: p2 '${title}' 에서 '새 이름 화면' 로`;
    await waitFor(async () => (await hostEval('window.__statusSeen')).some(([text, bad]) => text === want && !bad), '상태 줄').catch(async (e) => {
      throw new Error(`${e.message}: ${JSON.stringify(await hostEval('window.__statusSeen'))}`);
    });
    const summaries = await hostEval(`METHODS.readChanges({ since: ${JSON.stringify(before)} }).then((r) => r.newChanges.map((c) => c.summary))`);
    assert.deepEqual(summaries, [`화면 이름 바꿈: p2 '${title}' 에서 '새 이름 화면' 로`], JSON.stringify(summaries));
    // 코어가 주는 글은 영어 그대로다(AI 와 aic 명령이 읽는다)
    const raw = await api(`/api/documents/${encodeURIComponent(doc)}/changes?since=${encodeURIComponent(before)}`);
    assert.match(raw.newChanges[0].summary, /^Instance renamed: p2 from /);
    await hostEval(`sendRename({ id: 'p2', title: '새 이름 화면' }, ${JSON.stringify(title)}), true`);
    await waitFor(async () => (await rows()).some((r) => r[2] === `${title}(p2)`), '이름을 되돌림');
  });

  // 목록의 너비 조절(rawdev 2026-11-30 "마우스 클릭으로 조절할 수 있게"). 넓은 창(1300px)이라 한도는 160px 과 480px 이다
  const panelW = () => hostEval(`Math.round(document.getElementById('switchMenuWrap').getBoundingClientRect().width)`);
  const gripAt = () => hostEval(`(() => { const r = document.getElementById('switchMenuGrip').getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2), r.width, r.height]; })()`);
  const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra });
  /** 손잡이를 dx 만큼 끈다. 끄는 중간에 플러그인 화면이 포인터를 가져가지 않는지 함께 돌려준다. */
  const drag = async (dx) => {
    const [x, y] = await gripAt();
    await mouse('mousePressed', x, y);
    await mouse('mouseMoved', x + Math.round(dx / 2), y);
    // 커서가 플러그인 화면(iframe) 위를 지나도 끌기가 이어진다
    await mouse('mouseMoved', x + dx, y);
    const during = await hostEval(`[document.body.classList.contains('panel-resizing'), getComputedStyle(document.getElementById('view')).pointerEvents]`);
    await mouse('mouseReleased', x + dx, y);
    return during;
  };
  const key = async (k, code, vk) => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
  };

  await step('목록 오른쪽 끝의 손잡이를 끌면 너비가 160px 과 480px 사이에서 바뀌고, 끄는 동안 플러그인 화면은 포인터를 가져가지 않는다', async () => {
    await hostEval(`(() => { const w = document.getElementById('switchMenuWrap'); if (w.classList.contains('collapsed')) document.getElementById('instanceToggle').click(); return true; })()`);
    const [, , gw, gh] = await gripAt();
    assert.ok(gw > 0 && gh > 0, `손잡이가 보인다(${gw}x${gh})`);
    assert.deepEqual(await hostEval(`(() => { const g = document.getElementById('switchMenuGrip'); return [g.getAttribute('role'), g.getAttribute('aria-orientation'), g.tabIndex, g.getAttribute('aria-label'), getComputedStyle(g).cursor]; })()`), ['separator', 'vertical', 0, '화면 목록 너비 조절', 'col-resize']);
    assert.equal(await panelW(), 240);
    const during = await drag(100);
    assert.deepEqual(during, [true, 'none'], '끄는 동안');
    assert.equal(await panelW(), 340);
    assert.equal(await hostEval(`document.body.classList.contains('panel-resizing')`), false, '놓으면 끝난다');
    assert.equal(await hostEval(`getComputedStyle(document.getElementById('view')).pointerEvents`), 'auto', '놓으면 플러그인 화면이 다시 포인터를 받는다');
    await drag(400);
    assert.equal(await panelW(), 480, '가장 넓게');
    await drag(-600);
    assert.equal(await panelW(), 160, '가장 좁게');
    await drag(140);
    assert.equal(await panelW(), 300);
    assert.equal(await hostEval(`document.getElementById('switchMenuGrip').getAttribute('aria-valuenow')`), '300');
    await shot('04-너비-조절');
  });

  await step('고른 너비는 다시 열어도 남고, 숨겼다 보여도 그대로다', async () => {
    await send('Page.reload');
    await waitFor(() => hostEval(`document.querySelectorAll('#switchMenu button[data-instance]').length === 2`), '다시 연 화면', 15000);
    assert.equal(await panelW(), 300);
    await hostEval(`document.getElementById('instanceHide').click(), true`);
    const hidden = await gripAt();
    assert.deepEqual(hidden.slice(2), [0, 0], '목록을 숨기면 손잡이도 숨는다');
    await hostEval(`document.getElementById('instanceToggle').click(), true`);
    assert.equal(await panelW(), 300);
  });

  await step('손잡이를 두 번 누르면 240px 로 돌아가고, 왼쪽과 오른쪽 화살표는 16px 씩 바꾼다', async () => {
    const [x, y] = await gripAt();
    await mouse('mousePressed', x, y);
    await mouse('mouseReleased', x, y);
    await mouse('mousePressed', x, y, { clickCount: 2 });
    await mouse('mouseReleased', x, y, { clickCount: 2 });
    await waitFor(async () => (await panelW()) === 240, '240px');
    assert.equal(await hostEval(`document.activeElement?.id`), 'switchMenuGrip', '누르면 손잡이에 초점이 간다');
    await key('ArrowRight', 'ArrowRight', 39);
    await key('ArrowRight', 'ArrowRight', 39);
    assert.equal(await panelW(), 272);
    await key('ArrowLeft', 'ArrowLeft', 37);
    assert.equal(await panelW(), 256);
    // 한도 밖으로는 가지 않는다
    for (let i = 0; i < 10; i += 1) await key('ArrowLeft', 'ArrowLeft', 37);
    assert.equal(await panelW(), 160);
    assert.equal(await hostEval(`localStorage.getItem('aic.instancePanel.width')`), '160', '화살표로 바꾼 너비도 기억한다');
    await hostEval(`document.getElementById('switchMenuGrip').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })), true`);
    assert.equal(await panelW(), 240);
  });

  // 화면 그룹, 고르기, 여러 화면 지우기, 보관 작업으로 옮기기(032 43절)
  const groupsOf = async () => (await api(`/api/documents/${encodeURIComponent(doc)}/instances`)).groups;
  const groupOfScreen = async (id) => (await coreInstances()).find((i) => i.id === id).group;
  /** 화면의 끌어 놓기. 같은 DataTransfer 로 dragstart 와 drop 을 보낸다(브라우저 조종으로 실제 끌기를 흉내 내지 않는다). */
  const dragDrop = (fromSel, toSel) =>
    hostEval(`(() => { const dt = new DataTransfer(); const from = document.querySelector(${JSON.stringify(fromSel)}); const to = document.querySelector(${JSON.stringify(toSel)}); from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt })); to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt })); to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); return true; })()`);
  const headNames = () => hostEval(`[...document.querySelectorAll('#switchMenu .group-head[data-group] .group-name')].map((n) => n.textContent)`);
  let g1 = null;

  await step('[새 그룹] 은 이름을 묻고 그룹을 만든다. 줄의 [그룹] 메뉴와 끌어 놓기로 화면을 넣는다. 그룹이 없을 때는 그룹 머리가 없다', async () => {
    assert.equal(await hostEval(`document.querySelectorAll('#switchMenu .group-head').length`), 0);
    await hostEval(`document.getElementById('groupAdd').click(), true`);
    await waitFor(async () => (await dialogShown()) && (await hostEval(`Boolean(document.querySelector('#dialogExtra input[data-dialog-name]'))`)), '이름 창');
    assert.equal(await dialogText(), '새 그룹의 이름을 적으세요');
    await hostEval(`(() => { document.querySelector('#dialogExtra input[data-dialog-name]').value = '1화'; document.getElementById('dialogOk').click(); return true; })()`);
    await waitFor(async () => (await groupsOf()).length === 1, '그룹 하나');
    g1 = (await groupsOf())[0].id;
    await waitFor(async () => JSON.stringify(await headNames()) === '["1화"]', '그룹 머리');
    // [그룹] 메뉴로 p2 를 넣는다
    await hostEval(`document.querySelector('[data-group-menu-open="p2"]').click(), true`);
    await waitFor(() => hostEval(`Boolean(document.querySelector('[data-group-menu="p2"] [data-group-choice="${g1}"]'))`), '[그룹] 메뉴');
    await hostEval(`document.querySelector('[data-group-menu="p2"] [data-group-choice="${g1}"]').click(), true`);
    await waitFor(async () => (await groupOfScreen('p2')) === g1, 'p2 가 그룹에 듦');
    await waitFor(() => hostEval(`Boolean(document.querySelector('[data-group-body="${g1}"] [data-row="p2"]'))`), '그룹 안의 줄');
    // p1 을 끌어 그룹 머리에 놓는다
    await dragDrop('[data-row="p1"]', `[data-group="${g1}"]`);
    await waitFor(async () => (await groupOfScreen('p1')) === g1, 'p1 이 그룹에 듦');
    await waitFor(() => hostEval(`document.querySelectorAll('[data-group-body="${g1}"] .menu-row').length === 2`), '그룹 안의 두 줄');
    assert.equal(await hostEval(`document.querySelector('[data-group="${g1}"] .group-count').textContent`), '(2)');
    await shot('08-그룹');
  });

  await step('그룹 머리를 누르면 접고 편다. 접은 그룹에서도 지금 고치는 화면의 줄은 보이고, 접은 것은 다시 열어도 남는다', async () => {
    await hostEval(`document.querySelector('[data-group-toggle="${g1}"]').click(), true`);
    await waitFor(() => hostEval(`document.querySelector('[data-group-toggle="${g1}"]').getAttribute('aria-expanded') === 'false'`), '접힘');
    assert.deepEqual(await hostEval(`[...document.querySelectorAll('[data-group-body="${g1}"] .menu-row')].map((r) => r.dataset.row)`), ['p1'], '지금 고치는 화면만 보인다');
    assert.equal(await hostEval(`localStorage.getItem('aic.instancePanel.folded.' + ${JSON.stringify(doc)})`), JSON.stringify([g1]));
    await send('Page.reload');
    await waitFor(() => hostEval(`Boolean(document.querySelector('[data-group-toggle="${g1}"]'))`), '다시 연 화면', 15000);
    assert.equal(await hostEval(`document.querySelector('[data-group-toggle="${g1}"]').getAttribute('aria-expanded')`), 'false', '다시 열어도 접혀 있다');
    await hostEval(`document.querySelector('[data-group-toggle="${g1}"]').click(), true`);
    await waitFor(() => hostEval(`document.querySelectorAll('[data-group-body="${g1}"] .menu-row').length === 2`), '펼침');
  });

  let p3 = null;
  await step('AI 가 제안한 그룹은 머리가 점선이고 "AI 가 제안한 그룹" 과 [확정] 이 있다. [확정] 을 누르면 보통의 그룹이 된다. 그룹 머리를 끌어 차례를 바꾼다', async () => {
    const added = await mcp('add_instance', { document: doc, request_id: 'ai-add-grouped', base_revision: await latest(), package: 'aic.story', title: '컷', group: '컷 묶음' });
    assert.equal(added.ok, true, JSON.stringify(added));
    p3 = added.instance;
    const g2 = (await groupsOf()).find((g) => g.name === '컷 묶음').id;
    await waitFor(() => hostEval(`Boolean(document.querySelector('.group-head.suggested[data-group="${g2}"]'))`), '제안 그룹의 머리');
    assert.equal(await hostEval(`getComputedStyle(document.querySelector('[data-group="${g2}"]')).borderTopStyle`), 'dashed');
    assert.equal(await hostEval(`document.querySelector('[data-group="${g2}"] .group-note').textContent`), 'AI 가 제안한 그룹');
    await shot('09-제안-그룹');
    await hostEval(`document.querySelector('[data-group-confirm="${g2}"]').click(), true`);
    await waitFor(async () => (await groupsOf()).find((g) => g.id === g2).suggested === false, '확정');
    await waitFor(() => hostEval(`!document.querySelector('[data-group="${g2}"]').classList.contains('suggested')`), '점선이 없어짐');
    await dragDrop(`[data-group="${g2}"]`, `[data-group="${g1}"]`);
    await waitFor(async () => JSON.stringify((await groupsOf()).map((g) => g.id)) === JSON.stringify([g2, g1]), '차례');
    await waitFor(async () => JSON.stringify(await headNames()) === '["컷 묶음","1화"]', '머리의 차례');
  });

  // 폴더 나무(instances-and-switching.md 8절 6번, rawdev 2026-12-17). 그룹 안의 그룹, 5단계, 들여쓰기, 경로로 보이는 메뉴, 접은 그룹 아래의 길, 그룹 옮기기
  /** 그룹 머리의 가운데(위쪽 3분의 1 아래)에 끌어 놓는다. 그 그룹 안으로 넣는 것이다. */
  const dragInto = (fromSel, toSel) =>
    hostEval(`(() => { const dt = new DataTransfer(); const from = document.querySelector(${JSON.stringify(fromSel)}); const to = document.querySelector(${JSON.stringify(toSel)}); const r = to.getBoundingClientRect(); const at = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 10, clientY: r.top + r.height * 0.7 }; from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt })); to.dispatchEvent(new DragEvent('dragover', at)); to.dispatchEvent(new DragEvent('drop', at)); return true; })()`);
  const pathOf = async (id) => (await groupsOf()).find((g) => g.id === id)?.path;
  const statusSeen = () => hostEval('window.__treeStatus');
  let g3 = null;
  let g6 = null;

  await step('그룹 머리의 [+] 는 그 그룹 안에 새 그룹을 만든다. 안쪽 그룹은 조금씩 들여 쓰고, 5단계 그룹에는 [+] 가 없으며, 줄의 [그룹] 메뉴는 경로로 보인다', async () => {
    await hostEval(`document.querySelector('[data-group-sub="${g1}"]').click(), true`);
    await waitFor(async () => (await dialogShown()) && (await hostEval(`Boolean(document.querySelector('#dialogExtra select[data-dialog-parent]'))`)), '이름과 넣을 곳 창');
    assert.equal(await dialogText(), "'1화' 안에 만들 새 그룹의 이름을 적으세요");
    assert.equal(await hostEval(`document.querySelector('#dialogExtra select[data-dialog-parent]').value`), g1, '처음 고른 곳은 그 그룹이다');
    assert.deepEqual(await hostEval(`[...document.querySelectorAll('#dialogExtra select[data-dialog-parent] option')].map((o) => o.textContent)`), ['맨 위', '컷 묶음', '1화']);
    await shot('13-안에-새-그룹-창');
    await hostEval(`(() => { document.querySelector('#dialogExtra input[data-dialog-name]').value = '컷'; document.getElementById('dialogOk').click(); return true; })()`);
    g3 = await waitFor(async () => (await groupsOf()).find((g) => g.path === '1화/컷')?.id, '1화/컷');
    // 5단계까지 API 로 더 만든다: 1화/컷/장면/A/B
    let parent = g3;
    for (const name of ['장면', 'A', 'B']) {
      const made = await api(`/api/documents/${encodeURIComponent(doc)}/groups`, { requestId: `check-sub-${name}-${Date.now()}`, base: await latest(), action: 'add', name, parent });
      assert.equal(made.ok, true, JSON.stringify(made));
      parent = made.group;
    }
    g6 = parent;
    await waitFor(() => hostEval(`Boolean(document.querySelector('[data-group="${g6}"]'))`), '5단계 머리');
    assert.deepEqual(await hostEval(`[...document.querySelectorAll('#switchMenu .group-head[data-group]')].map((h) => [h.querySelector('.group-name').textContent, h.dataset.depth, getComputedStyle(h).marginLeft])`), [
      ['컷 묶음', '1', '0px'],
      ['1화', '1', '0px'],
      ['컷', '2', '8px'],
      ['장면', '3', '16px'],
      ['A', '4', '24px'],
      ['B', '5', '32px'],
    ]);
    assert.equal(await hostEval(`Boolean(document.querySelector('[data-group-sub="${g6}"]'))`), false, '5단계 그룹에는 [+] 가 없다');
    assert.equal(await hostEval(`Boolean(document.querySelector('[data-group-sub="${g3}"]'))`), true);
    // 줄의 [그룹] 메뉴: 그룹을 경로로 보이고, 고르면 그 그룹에 넣는다
    await hostEval(`document.querySelector('[data-group-menu-open="p2"]').click(), true`);
    await waitFor(() => hostEval(`Boolean(document.querySelector('[data-group-menu="p2"] [data-group-choice="${g6}"]'))`), '[그룹] 메뉴');
    assert.equal(await hostEval(`document.querySelector('[data-group-menu="p2"] [data-group-choice="${g6}"]').textContent`), '1화/컷/장면/A/B');
    await hostEval(`document.querySelector('[data-group-menu="p2"] [data-group-choice="${g6}"]').click(), true`);
    await waitFor(async () => (await groupOfScreen('p2')) === g6, 'p2 가 5단계 그룹에 듦');
    await waitFor(() => hostEval(`Boolean(document.querySelector('[data-group-body="${g6}"][data-depth="5"] [data-row="p2"]'))`), '5단계 그룹의 줄');
    // 5단계의 줄도 목록 너비(240px) 안에 들어간다
    assert.equal(await hostEval(`(() => { const m = document.getElementById('switchMenu').getBoundingClientRect(); const r = document.querySelector('[data-row="p2"]').getBoundingClientRect(); return r.right <= m.right + 0.5 && r.left >= m.left; })()`), true, '5단계 줄의 너비');
    assert.equal(await hostEval(`document.getElementById('switchMenu').scrollWidth > document.getElementById('switchMenu').clientWidth`), false, '목록이 옆으로 넘치지 않는다');
    assert.equal(await hostEval(`document.querySelector('[data-group="${g1}"] .group-count').textContent`), '(2)', '머리의 수는 안쪽 그룹의 화면까지다');
    await shot('14-폴더-나무');
  });

  await step('접은 그룹 아래에서도 지금 고치는 화면으로 가는 그룹과 그 줄은 보인다(위로 이어지는 길 전체)', async () => {
    await hostEval(`document.querySelector('[data-group-toggle="${g1}"]').click(), true`);
    await waitFor(() => hostEval(`document.querySelector('[data-group-toggle="${g1}"]').getAttribute('aria-expanded') === 'false'`), '1화 접힘');
    // 지금 고치는 화면은 1화 에 바로 든 p1 이다. 안쪽 그룹은 그 길이 아니므로 숨는다
    assert.deepEqual(await hostEval(`[document.querySelector('[data-group="${g3}"]') === null, [...document.querySelectorAll('[data-group-body="${g1}"] .menu-row')].map((r) => r.dataset.row)]`), [true, ['p1']]);
    // 5단계 안의 p2 로 옮기면 접은 1화 아래에 p2 로 가는 그룹들과 p2 의 줄만 보인다
    const sw = await api(`/api/documents/${encodeURIComponent(doc)}/switch`, { requestId: `check-switch-p2-${Date.now()}`, base: await latest(), to: 'p2' });
    assert.equal(sw.switched, true, JSON.stringify(sw));
    await waitFor(() => hostEval(`Boolean(document.querySelector('[data-group-body="${g6}"] [data-row="p2"]'))`), '길의 줄');
    assert.deepEqual(await hostEval(`[...document.querySelectorAll('#switchMenu .group-head[data-group] .group-name')].map((n) => n.textContent)`), ['컷 묶음', '1화', '컷', '장면', 'A', 'B']);
    assert.deepEqual(await hostEval(`[...document.querySelectorAll('#switchMenu .menu-row')].map((r) => r.dataset.row)`), ['p3', 'p2'], '접은 1화 의 p1 은 숨는다');
    await shot('15-접은-그룹의-길');
    // 되돌린다: p1 로 옮기고 1화 를 편다
    const back = await api(`/api/documents/${encodeURIComponent(doc)}/switch`, { requestId: `check-switch-p1b-${Date.now()}`, base: await latest(), to: 'p1' });
    assert.equal(back.switched, true, JSON.stringify(back));
    await hostEval(`document.querySelector('[data-group-toggle="${g1}"]').click(), true`);
    await waitFor(() => hostEval(`document.querySelectorAll('#switchMenu .menu-row').length === 3`), '펼침');
  });

  await step('그룹 머리를 끌어 다른 그룹 안으로 옮기고, 자기 안쪽으로 놓으면 거절 글이 보인다. 폴더 아이콘의 메뉴로 맨 위로 옮기고, [풀기] 는 안쪽 그룹을 한 단계 위로 올린다', async () => {
    await hostEval(`(() => { window.__treeStatus = []; const el = document.getElementById('status'); new MutationObserver(() => window.__treeStatus.push(el.textContent)).observe(el, { childList: true, characterData: true, subtree: true }); return true; })()`);
    // 1화/컷(아래로 4단계)을 컷 묶음 안으로: 1 + 4 = 5 단계
    const g2 = (await groupsOf()).find((g) => g.name === '컷 묶음').id;
    await dragInto(`[data-group="${g3}"]`, `[data-group="${g2}"]`);
    await waitFor(async () => (await pathOf(g6)) === '컷 묶음/컷/장면/A/B', '컷 묶음 안으로');
    // 컷 묶음을 자기 안쪽 B 에 놓는다: 코어가 group_cycle 로 거절하고 화면의 언어로 보인다
    await dragInto(`[data-group="${g2}"]`, `[data-group="${g6}"]`);
    await waitFor(async () => (await statusSeen()).includes('그룹을 자기 안이나 자기 안쪽 그룹 안으로 옮길 수 없습니다'), '거절 글').catch(async (e) => {
      throw new Error(`${e.message}: ${JSON.stringify(await statusSeen())}`);
    });
    // 1화 를 B(5단계) 안으로: 메뉴에는 5단계를 넘는 곳이 없다
    await hostEval(`document.querySelector('[data-group-place-open="${g3}"]').click(), true`);
    await waitFor(() => hostEval(`Boolean(document.querySelector('[data-group-place="${g3}"]'))`), '옮길 곳 메뉴');
    assert.deepEqual(await hostEval(`[...document.querySelectorAll('[data-group-place="${g3}"] button')].map((b) => b.textContent)`), ['맨 위로', '1화']);
    await shot('16-그룹-옮기기-메뉴');
    await hostEval(`document.querySelector('[data-group-place="${g3}"] [data-group-place-choice=""]').click(), true`);
    await waitFor(async () => (await groupsOf()).find((g) => g.id === g3)?.parent === null, '맨 위로');
    // [풀기]: 컷/장면 을 풀면 A 가 컷 안으로 올라온다. 화면은 지워지지 않는다
    const g4 = (await groupsOf()).find((g) => g.path === '컷/장면').id;
    await hostEval(`document.querySelector('[data-group-ungroup="${g4}"]').click(), true`);
    await waitFor(async () => (await pathOf(g6)) === '컷/A/B', '한 단계 위로');
    assert.equal(await coreActive('p2'), true);
    await waitFor(() => hostEval(`document.querySelectorAll('#switchMenu .menu-row').length === 3`), '세 줄');
    await shot('17-풀기-뒤');
  });

  await step('[고르기] 는 줄마다 고르는 상자와 아래 띠를 낸다. 띠의 [지우기] 는 여러 화면을 한 번에 지우고, 지금 고치는 화면이 들어 있으면 빼고 지울지 묻는다', async () => {
    await hostEval(`document.getElementById('pickToggle').click(), true`);
    await waitFor(() => hostEval(`!document.getElementById('pickBar').hidden && document.querySelectorAll('#switchMenu input[data-pick]').length === 3`), '고르기 띠');
    assert.deepEqual(await hostEval(`[...document.querySelectorAll('#pickBar button')].map((b) => [b.textContent, b.disabled])`), [['지우기', true], ['옮기기', true], ['그룹으로', true], ['취소', false]]);
    for (const id of ['p1', p3]) await hostEval(`(() => { const c = document.querySelector('[data-pick="${id}"]'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await waitFor(() => hostEval(`document.querySelector('#pickBar .pick-count').textContent === '2개 고름'`), '2개 고름');
    assert.equal(await hostEval(`[...document.getElementById('pickBar').childNodes].some((n) => n.nodeType !== 1)`), false, '띠에 글(null 같은 것)이 남지 않는다');
    await shot('10-고르기-띠');
    await hostEval(`document.querySelector('[data-pick-remove]').click(), true`);
    await waitFor(async () => (await dialogShown()) && (await dialogText()).startsWith('화면 2개를 지웁니다'), '지우기 확인 창');
    await hostEval(`document.getElementById('dialogOk').click(), true`);
    await waitFor(async () => (await dialogShown()) && (await dialogText()) === "지금 고치는 화면 'Story List' 은 지울 수 없습니다. 그 화면만 빼고 지울까요?", '빼고 지울지 묻는 창');
    await hostEval(`document.getElementById('dialogOk').click(), true`);
    await waitFor(async () => (await coreActive(p3)) === false, '컷을 지움');
    assert.equal(await coreActive('p1'), true);
    await waitFor(() => hostEval(`document.getElementById('pickBar').hidden && document.querySelectorAll('input[data-pick]').length === 0`), '고르기 끝');
    await waitFor(removedShown, '지운 화면 칸');
  });

  await step('[옮기기] 는 확인 창 하나로 묻고 보관 작업을 만들어 옮긴다. 옮긴 화면은 아래 칸에 있고, 작업 목록에서 보관 작업은 원래 작업 아래에 접혀 나온다', async () => {
    await hostEval(`document.getElementById('pickToggle').click(), true`);
    await waitFor(() => hostEval(`Boolean(document.querySelector('[data-pick="p2"]'))`), '고르는 상자');
    await hostEval(`(() => { const c = document.querySelector('[data-pick="p2"]'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await hostEval(`document.querySelector('[data-pick-move]').click(), true`);
    await waitFor(async () => (await dialogShown()) && (await dialogText()).startsWith('화면 1개를 보관 작업으로 옮깁니다'), '옮기기 확인 창');
    assert.equal(await dialogText(), "화면 1개를 보관 작업으로 옮깁니다. 보관 작업 '화면 목록 확인 (archive)' 을 새로 만듭니다. 이 작업에서는 빠지고, 보관 작업에서 읽고 고칠 수 있습니다");
    assert.deepEqual(await hostEval(`[document.getElementById('dialogOk').textContent, document.getElementById('dialogOk').classList.contains('danger')]`), ['옮기기', false]);
    await shot('11-옮기기-확인-창');
    await hostEval(`document.getElementById('dialogOk').click(), true`);
    const moved = await waitFor(async () => (await coreInstances()).find((i) => i.id === 'p2').movedTo, '옮김');
    await waitFor(() => hostEval(`!document.getElementById('movedScreens').hidden && Boolean(document.querySelector('[data-moved="p2"]'))`), '옮긴 화면 칸');
    assert.equal(await hostEval(`document.getElementById('movedHead').textContent`), '보관 작업으로 옮긴 화면 (1)');
    // 옮긴 화면만 있던 그룹은 없어지고, 이 작업의 목록에는 p1 만 남는다
    assert.deepEqual((await rows()).map((r) => r[2]), ['Story List(p1)']);
    // 작업 목록: 보관 작업은 원래 작업의 줄에서 펼친다
    await hostEval(`document.getElementById('workOpen').click(), true`);
    await waitFor(() => hostEval(`Boolean(document.querySelector('[data-work-archives="${doc}"]'))`), '작업 목록의 [보관 작업]');
    assert.equal(await hostEval(`Boolean(document.querySelector('[data-work-row="${moved.document}"]'))`), false, '처음에는 접혀 있다');
    await hostEval(`document.querySelector('[data-work-archives="${doc}"]').click(), true`);
    await waitFor(() => hostEval(`Boolean(document.querySelector('.work-row.archive-row[data-work-row="${moved.document}"]'))`), '보관 작업의 줄');
    assert.equal(await hostEval(`document.querySelector('[data-work-row="${moved.document}"] .work-name').textContent`), '화면 목록 확인 (archive)');
    await shot('12-작업-목록의-보관-작업');
    await hostEval(`document.getElementById('homeClose').click(), true`);
  });

  await step('좁은 창(375px)에서 목록의 줄과 화면이 옆으로 넘치지 않는다', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await sleep(300);
    // 목록이 숨겨져 있으면 보이게 한다
    await hostEval(`(() => { const w = document.getElementById('switchMenuWrap'); if (w.classList.contains('collapsed')) document.getElementById('instanceToggle').click(); return true; })()`);
    await sleep(200);
    assert.equal(await hostEval(`document.documentElement.scrollWidth > window.innerWidth`), false, '화면');
    const over = await hostEval(`[...document.querySelectorAll('#switchMenu .menu-row')].filter((r) => r.scrollWidth > r.clientWidth || r.getBoundingClientRect().right > window.innerWidth).length`);
    assert.equal(over, 0, '목록의 줄');
    assert.equal(await hostEval(`document.getElementById('switchMenu').scrollWidth > document.getElementById('switchMenu').clientWidth`), false, '목록');
    // 목록이 플러그인 화면 위에 겹치는 배치에서는 너비 손잡이가 없고 목록은 창 너비를 쓴다(420px 보다 좁은 창). 플러그인 화면도 창 너비다
    assert.equal(await hostEval(`getComputedStyle(document.getElementById('switchMenuGrip')).display`), 'none', '너비 손잡이');
    assert.equal(await hostEval(`Math.round(document.getElementById('switchMenuWrap').getBoundingClientRect().width) === document.documentElement.clientWidth`), true, '목록의 너비');
    assert.equal(await hostEval(`Math.round(document.getElementById('view').getBoundingClientRect().width) === document.documentElement.clientWidth`), true, '플러그인 화면의 너비');
    await shot('03-좁은-창');
    await send('Emulation.setDeviceMetricsOverride', WIDE);
  });

  await step('화면에 스크립트 오류가 없다', async () => {
    assert.deepEqual(problems, []);
  });
} catch (e) {
  exitCode = 1;
  console.log(`중단: ${e.stack ?? e.message}`);
} finally {
  console.log(`
${results.filter((r) => r.startsWith('통과')).length} 통과, ${results.filter((r) => r.startsWith('실패')).length} 실패. 화면 사진: ${shots}`);
  await finish();
}
