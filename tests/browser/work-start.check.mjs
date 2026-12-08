// 처음 화면의 새 작업과 작업 열기, 작업 하나 내보내기와 가져오기(032 35.2절, 35.3절)를 실제 브라우저로 본다. npm test 에는 넣지 않는다.
//   node tests/browser/work-start.check.mjs
// 빈 데이터 폴더로 aic start(소스)를 켜고, 종류 아이콘으로 작업을 만들고, 위쪽 줄의 작업 이름으로 목록을 열어 옮기고, 같은 이름을 막고,
// 줄의 내보내기 버튼으로 받은 파일(zip 묶음)을 가져오기 버튼과 끌어다 놓기로 다시 넣는다. AI 의 create_document 가 여는 줄인 선택창과 /api/home 이
// 없는 옛 코어의 모양도 본다. Edge 나 Chrome 이 필요하다. 다른 곳에 있으면 AIC_BROWSER 에 경로를 적는다. 포트는 AIC_PORT(기본 4401)와
// 그다음 번호(브라우저 조종)를 쓴다. 화면 사진은 AIC_SHOTS 폴더에 남긴다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { register } from 'tsx/esm/api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const Database = createRequire(import.meta.url)('better-sqlite3');
// 내려받은 작업 묶음(zip)은 코어의 읽기(bundle.ts)로 연다. 이 파일은 node 로 바로 돌리므로 그 .ts 만 tsx 로 읽는다
register();
const { listZip, readZipEntry } = await import('../../packages/core/src/store/bundle.ts');
const PORT = Number(process.env.AIC_PORT ?? 4401);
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-work-start-'));
const data = path.join(tmp, 'data');
const downloads = path.join(tmp, 'downloads');
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(shots, { recursive: true });
fs.mkdirSync(downloads, { recursive: true });
// 화면의 글은 한국어로 본다(이 컴퓨터의 언어와 상관없이). AIC_CHECK_LANG=en 이면 영어 화면을 띄워 눈으로 본다
const core = spawn(process.execPath, ['--import', 'tsx', 'packages/cli/src/aic.ts', 'start', '--port', String(PORT), '--data', data], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, AIC_LANG: process.env.AIC_CHECK_LANG ?? 'ko' } });
let coreOut = '';
core.stdout.on('data', (c) => (coreOut += c));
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
async function centerOf(selector) {
  await waitFor(() => hostEval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && el.getClientRects().length > 0; })()`), selector);
  return hostEval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
}
async function hostClick(selector) {
  const p = await centerOf(selector);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
}
async function press(key, code = key, keyCode = 13) {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
}
/** 파일 고르는 칸에 파일을 넣는다. 사람이 파일 창에서 고른 것처럼 change 가 일어난다. */
async function chooseFile(selector, file) {
  await waitFor(() => hostEval(`!!document.querySelector(${JSON.stringify(selector)})`), selector);
  const doc = await send('DOM.getDocument', { depth: -1, pierce: true });
  const { nodeId } = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector });
  await send('DOM.setFileInputFiles', { nodeId, files: [file] });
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

/** 작업을 연 뒤의 알림. 화면이 개념을 읽으면 "<알림>. 기준 h3" 이 된다. */
const noted = (status, note) => status === note || new RegExp(`^${note.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\. 기준 h\\d+$`).test(status);

const today = () => {
  const d = new Date();
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

try {
  await waitFor(() => fs.existsSync(path.join(data, 'keys.json')) && coreOut.includes('Press Ctrl+C to stop.'), '코어', 60000);
  const keys = JSON.parse(fs.readFileSync(path.join(data, 'keys.json'), 'utf8'));
  const api = async (p, body) => {
    const res = await fetch(`${U}${p}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${keys.human}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return res.json();
  };
  let mcpSession = null;
  let mcpId = 0;
  /** AI 키로 MCP 도구를 부른다. 처음 부를 때 세션을 연다(코어는 이때 AI 가 연결했다고 적는다). */
  const mcp = async (tool, args) => {
    const headers = { authorization: `Bearer ${keys.ai}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (!mcpSession) {
      const init = await fetch(`${U}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpId, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'work-start-check', version: '1' } } }) });
      mcpSession = init.headers.get('mcp-session-id');
      await init.text();
      await (await fetch(`${U}/mcp`, { method: 'POST', headers: { ...headers, 'mcp-session-id': mcpSession }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) })).text();
    }
    const r = await fetch(`${U}/mcp`, { method: 'POST', headers: { ...headers, 'mcp-session-id': mcpSession }, body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpId, method: 'tools/call', params: { name: tool, arguments: args } }) });
    const j = await r.json();
    if (j.error) throw new Error(JSON.stringify(j.error));
    return JSON.parse(j.result.content[0].text);
  };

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
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('DOM.enable');
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true });
  const WIDE = { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false };
  await send('Emulation.setDeviceMetricsOverride', WIDE);
  await send('Page.navigate', { url: `${U}/#key=${keys.human}` });
  await waitFor(() => hostEval(`document.getElementById('status').textContent !== '연결하는 중'`), '화면', 15000);
  // AI 연결 칸은 이 확인과 상관없으므로 닫는다
  await waitFor(() => hostEval(`!document.getElementById('guidePanel').hidden`), 'AI 연결 칸', 15000).catch(() => undefined);
  await hostEval(`(() => { const b = document.getElementById('guideClose'); if (b && !document.getElementById('guidePanel').hidden) b.click(); return true; })()`);
  const text = (selector) => hostEval(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);
  const visible = (selector) => hostEval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && el.getClientRects().length > 0; })()`);
  const home = await api('/api/home');
  assert.equal(home.ok, true, JSON.stringify(home));
  const kinds = home.plugins;
  const tree = kinds.find((p) => p.package === 'aic.tree') ?? kinds[0];
  const other = kinds.find((p) => p.package === 'aic.story') ?? kinds.find((p) => p.package !== tree.package);
  let doc1 = '';
  let doc2 = '';
  let name1 = '';
  let exported = '';

  await step(`처음 화면에 종류 아이콘 ${Math.min(8, kinds.length)}개와 "그 외 플러그인" 버튼, 아직 작업이 없다는 글이 보인다(종류 ${kinds.length}개)`, async () => {
    await waitFor(() => visible('#home [data-kind]'), '처음 화면의 종류 아이콘', 15000);
    assert.equal(await hostEval(`document.getElementById('workOpen').hidden`), true, '작업을 열지 않았으면 위쪽 줄의 작업 이름은 없다');
    assert.equal(await hostEval(`document.querySelectorAll('#home [data-kind]').length`), Math.min(8, kinds.length));
    assert.match(await text('#home [data-home-empty]'), /^아직 작업이 없습니다\. 위에서 종류를 골라 새 작업을 만들거나, AI 에게 만들어 달라고 말합니다\.$/);
    // 앞의 여덟 개는 코어가 준 차례(자주 쓰는 것이 앞)다
    assert.deepEqual(await hostEval(`[...document.querySelectorAll('#home [data-kind]')].map((b) => b.dataset.kind)`), kinds.slice(0, 8).map((p) => p.package));
    // 아이콘이 있는 플러그인은 img 로, 없는 것은 이름의 첫 글자로 보인다
    for (const p of kinds.slice(0, 8)) {
      const sel = `#home [data-kind="${p.package}"]`;
      if (p.icon) {
        await waitFor(() => hostEval(`(() => { const i = document.querySelector('${sel} img'); return !!i && i.complete && i.naturalWidth > 0; })()`), `${p.package} 의 아이콘`);
        assert.equal(await hostEval(`document.querySelector('${sel} img').getAttribute('src')`), `/plugin/${p.package}/${p.icon}`);
      } else assert.equal(await text(`${sel} .kind-icon.letter`), [...p.title][0].toUpperCase(), p.package);
      assert.equal(await text(`${sel} .kind-name`), p.title);
    }
    if (kinds.length > 8) {
      assert.equal(await text('#home [data-more-kinds] .kind-name'), '그 외 플러그인');
      await hostClick('#home [data-more-kinds]');
      await waitFor(async () => (await hostEval(`document.querySelectorAll('#home [data-kind]').length`)) === kinds.length, '그 외 플러그인 펼침');
      assert.equal(await text('#home [data-more-kinds] .kind-name'), '접기');
      await shot('01b-그-외-플러그인');
      await hostClick('#home [data-more-kinds]');
      await waitFor(async () => (await hostEval(`document.querySelectorAll('#home [data-kind]').length`)) === 8, '그 외 플러그인 접기');
    } else assert.equal(await hostEval(`!!document.querySelector('#home [data-more-kinds]')`), false, '여덟 개 이하면 버튼이 없다');
    await shot('01-처음-화면');
  });

  await step('종류를 누르면 "<종류 이름> 월-일" 이 골라진 채 채워지고, Enter 로 작업이 만들어져 열린다', async () => {
    if (!(await hostEval(`!!document.querySelector('#home [data-kind="${tree.package}"]')`))) await hostClick('#home [data-more-kinds]');
    await hostClick(`#home [data-kind="${tree.package}"]`);
    await waitFor(() => hostEval(`!!document.querySelector('#home [data-home-field="title"]')`), '이름 칸');
    name1 = `${tree.title} ${today()}`;
    const field = await hostEval(`(() => { const i = document.querySelector('#home [data-home-field="title"]'); return { value: i.value, focused: document.activeElement === i, start: i.selectionStart, end: i.selectionEnd }; })()`);
    assert.deepEqual(field, { value: name1, focused: true, start: 0, end: name1.length });
    assert.equal(await hostEval(`document.querySelector('#home [data-kind="${tree.package}"]').getAttribute('aria-pressed')`), 'true');
    // 저장소가 하나면 고르는 칸이 없다
    assert.equal(await hostEval(`!!document.querySelector('#home [data-home-storage]')`), false);
    await shot('02-종류를-누른-뒤');
    await press('Enter');
    await waitFor(() => hostEval(`!!documentId && !document.getElementById('view').hidden && document.getElementById('home').hidden`), '만든 작업이 열림', 15000);
    doc1 = await hostEval('documentId');
    const docs = await api('/api/documents');
    assert.deepEqual(docs.map((d) => d.title), [name1]);
    assert.equal((await api('/api/home')).documents[0].plugin, tree.package);
    await waitFor(async () => (await text('#workTitle')) === name1, '위쪽 줄의 작업 이름');
    assert.match(await hostEval(`document.getElementById('workOpen').title`), new RegExp(`작업 id ${doc1}, 저장소 로컬`));
    // 화면이 개념을 읽으면 기준이 뒤에 붙는다. 다음 변경이 오면 알림은 지운다
    await waitFor(async () => noted(await text('#status'), `새로 만들었습니다: ${name1}`), '상태 줄');
    const latest = (await api(`/api/documents/${doc1}/instances`)).latest;
    const added = await api(`/api/documents/${doc1}/operations`, { requestId: 'check-1', base: latest, steps: [{ op: 'node.add', input: { title: '뿌리' } }] });
    assert.equal(added.ok, true, JSON.stringify(added));
    await waitFor(async () => /^기준 h\d+$/.test(await text('#status')), '다음 변경에서 알림이 지워짐');
  });

  await step('작업 이름 뒤에 저장소 표시(데이터베이스 아이콘과 "로컬")가 저장소가 하나여도 보이고, title 은 SQLite 파일 경로다. 이름이 길면 이름만 줄어든다', async () => {
    await waitFor(async () => (await text('#workStorage')) === '로컬', '저장소 표시');
    assert.equal(await hostEval(`document.getElementById('workStorage').hidden`), false);
    assert.equal(await hostEval(`!!document.querySelector('#workStorage svg path')`), true, '데이터베이스 아이콘');
    const st = (await api('/api/storages')).storages.find((s) => s.isDefault);
    assert.ok(st?.folder, JSON.stringify(st));
    const sep = st.folder.includes('\\') ? '\\' : '/';
    assert.equal(await hostEval(`document.getElementById('workStorage').title`), `저장소 로컬: SQLite 파일 ${st.folder}${st.folder.endsWith(sep) ? '' : sep}aic.sqlite`);
    // 이름을 아주 길게 하면 이름은 말줄임으로 줄고 저장소 표시는 다 보인다
    const fit = await hostEval(`(() => {
      const title = document.getElementById('workTitle');
      const label = document.getElementById('workStorage');
      title.textContent = '아주 긴 작업 이름 '.repeat(20);
      const r = { titleCut: title.scrollWidth > title.clientWidth, labelWhole: label.scrollWidth <= label.clientWidth + 1, labelWidth: label.getBoundingClientRect().width, inside: label.getBoundingClientRect().right <= document.getElementById('workOpen').getBoundingClientRect().right + 0.5 };
      updateWorkButton();
      return r;
    })()`);
    assert.equal(fit.titleCut, true, JSON.stringify(fit));
    assert.equal(fit.labelWhole, true, JSON.stringify(fit));
    assert.equal(fit.inside, true, JSON.stringify(fit));
    assert.ok(fit.labelWidth > 20, JSON.stringify(fit));
    assert.equal(await text('#workTitle'), name1, '다시 그리면 이름이 돌아온다');
    await shot('02b-저장소-표시');
  });

  await step('위쪽 줄의 작업 이름을 누르면 작업 열기 목록이 열리고, 지금 작업이 표시되며, 줄을 눌러 다른 작업으로 옮긴다', async () => {
    const made = await api('/api/documents', { title: '둘째 작업', plugin: other.package });
    assert.ok(made.documentId, JSON.stringify(made));
    doc2 = made.documentId;
    await hostClick('#workOpen');
    await waitFor(async () => (await hostEval(`document.querySelectorAll('#homeDialog [data-work-row]').length`)) === 2, '목록의 두 줄');
    assert.equal(await hostEval(`document.getElementById('workOpen').getAttribute('aria-expanded')`), 'true');
    // 최근에 고친 것이 위다
    assert.deepEqual(await hostEval(`[...document.querySelectorAll('#homeDialog [data-work-row]')].map((r) => r.dataset.workRow)`), [doc2, doc1]);
    assert.equal(await hostEval(`document.querySelector('#homeDialog [data-work-row="${doc1}"]').classList.contains('current')`), true);
    assert.equal(await text(`#homeDialog [data-work-row="${doc1}"] .work-now`), '열림');
    assert.equal(await hostEval(`document.querySelector('#homeDialog [data-work="${doc1}"]').title`), `작업 id ${doc1}, 저장소 로컬`);
    assert.match(await text(`#homeDialog [data-work-row="${doc1}"] .work-when`), /^\d{2}:\d{2}$/, '오늘 고친 작업은 시각만 보인다');
    assert.ok(await hostEval(`!!document.querySelector('#homeDialog [data-work-row="${doc2}"] .kind-icon')`));
    // 작업이 여덟 개 이하면 찾기 칸은 없다
    assert.equal(await hostEval(`!!document.querySelector('#homeDialog [data-home-field="query"]')`), false);
    // 창은 위쪽 줄 아래에 겹쳐 열린다
    assert.ok(await hostEval(`document.querySelector('#homeDialog .box').getBoundingClientRect().top >= document.querySelector('header').getBoundingClientRect().bottom`));
    await shot('03-작업-목록');
    await hostClick(`#homeDialog [data-work="${doc2}"]`);
    await waitFor(() => hostEval(`documentId === ${JSON.stringify(doc2)} && document.getElementById('homeDialog').hidden`), '둘째 작업으로 옮김');
    await waitFor(async () => (await text('#workTitle')) === '둘째 작업', '위쪽 줄의 이름');
    // Esc 로 닫는다
    await hostClick('#workOpen');
    await waitFor(() => hostEval(`!document.getElementById('homeDialog').hidden`), '다시 열림');
    await press('Escape', 'Escape', 27);
    await waitFor(() => hostEval(`document.getElementById('homeDialog').hidden`), 'Esc 로 닫힘');
  });

  await step('같은 이름을 적으면 만들지 않고 "같은 이름의 작업이 있습니다" 와 그 작업을 여는 버튼이 나온다. 기본 이름은 뒤에 2 를 붙인다', async () => {
    await hostClick('#newWork');
    await waitFor(() => hostEval(`!document.getElementById('homeDialog').hidden && document.activeElement?.matches('#homeDialog [data-kind]')`), '+ 버튼으로 연 창의 첫 종류 아이콘');
    if (!(await hostEval(`!!document.querySelector('#homeDialog [data-kind="${tree.package}"]')`))) await hostClick('#homeDialog [data-more-kinds]');
    await hostClick(`#homeDialog [data-kind="${tree.package}"]`);
    await waitFor(() => hostEval(`document.querySelector('#homeDialog [data-home-field="title"]')?.value === ${JSON.stringify(`${name1} 2`)}`), '기본 이름에 2');
    await hostEval(`document.querySelector('#homeDialog [data-home-field="title"]').select(), true`);
    await send('Input.insertText', { text: name1 });
    await waitFor(() => visible('#homeDialog [data-home-dup]'), '같은 이름 알림');
    assert.match(await text('#homeDialog [data-home-dup]'), /^같은 이름의 작업이 있습니다\.열기$/);
    assert.equal(await hostEval(`document.querySelector('#homeDialog [data-home-create]').disabled`), true);
    await press('Enter');
    await sleep(600);
    assert.equal((await api('/api/documents')).length, 2, '만들지 않는다');
    await shot('04-같은-이름');
    await hostClick(`#homeDialog [data-home-open-dup="${doc1}"]`);
    await waitFor(() => hostEval(`documentId === ${JSON.stringify(doc1)} && document.getElementById('homeDialog').hidden`), '그 작업이 열림');
  });

  await step('줄의 내보내기 버튼은 저장할 곳을 물을 때 .zip 이름을 권한다', async () => {
    // 실제 창은 headless 에서 답할 수 없으므로 같은 모양의 가짜로 바꾸고 취소한다
    await hostEval(`(() => { window.__pick = []; window.showSaveFilePicker = async (opts) => { window.__pick.push(opts); throw new DOMException('취소', 'AbortError'); }; return true; })()`);
    await hostClick('#workOpen');
    await waitFor(() => visible(`#homeDialog [data-work-export="${doc1}"]`), '내보내기 버튼');
    // 창을 연 뒤 목록을 다시 읽어 다시 그리는 사이에 누르면 누름이 사라진다. 다 그린 뒤에 누른다
    await sleep(500);
    await hostClick(`#homeDialog [data-work-export="${doc1}"]`);
    await waitFor(() => hostEval('window.__pick.length === 1'), '저장할 곳을 묻는 창');
    const asked = await hostEval('window.__pick[0]');
    assert.match(asked.suggestedName, new RegExp(`^aic-${name1}-\\d{8}\\.zip$`));
    assert.deepEqual(asked.types[0].accept, { 'application/zip': ['.zip'] });
    await hostClick('#homeClose');
    await waitFor(() => hostEval(`document.getElementById('homeDialog').hidden`), '창 닫힘');
  });

  await step('줄의 내보내기 버튼은 /api/documents/<id>/export?bundle=1 을 부르고, 저장할 곳을 묻는 창이 없으면 내려받기 폴더에 README.txt 와 그 작업만 든 work.sqlite 를 담은 zip 을 저장한다', async () => {
    await hostEval(`(() => { window.__urls = []; const keep = window.fetch; window.fetch = (...a) => { window.__urls.push(String(a[0])); return keep(...a); }; window.showSaveFilePicker = undefined; return true; })()`);
    await hostClick('#workOpen');
    await waitFor(() => visible(`#homeDialog [data-work-export="${doc1}"]`), '내보내기 버튼');
    assert.equal(await hostEval(`document.querySelector('#homeDialog [data-work-export="${doc1}"]').title`), '작업 내보내기(다른 컴퓨터나 다른 사람에게 줄 파일)');
    // 앞 단계와 같다. 창을 연 뒤 목록을 다시 그리는 사이에 누르면 누름이 사라진다(컴퓨터가 바쁠 때 드물게). 다 그린 뒤에 누른다
    await sleep(500);
    await hostClick(`#homeDialog [data-work-export="${doc1}"]`);
    exported = await waitFor(() => {
      const f = fs.readdirSync(downloads).find((x) => x.endsWith('.zip'));
      return f ? path.join(downloads, f) : null;
    }, '내려받은 파일', 20000);
    assert.match(path.basename(exported), new RegExp(`^aic-${name1}-\\d{8}\\.zip$`));
    assert.ok((await hostEval('window.__urls')).includes(`/api/documents/${doc1}/export?bundle=1`));
    await waitFor(async () => (await text('#status')).startsWith(`내보냈습니다: ${name1}.`), '상태 줄');
    assert.equal(
      await text('#status'),
      `내보냈습니다: ${name1}. zip 파일 하나에 작업 파일, 안내 파일(README.txt), 결과물 파일 0개를 담았습니다. 작업 파일에는 지운 내용과 메모를 포함한 변경 기록이 모두 들어 있습니다. 받는 사람은 작업 목록 위의 가져오기 버튼으로 넣습니다.`,
    );
    await sleep(300);
    assert.deepEqual((await listZip(exported)).map((e) => e.name), ['README.txt', 'work.sqlite'], '결과물이 없는 작업이라 outputs/ 가 없다');
    assert.match((await readZipEntry(exported, 'README.txt')).toString('utf8'), new RegExp(`^AIC work: "${name1}"\\n`));
    const inner = path.join(tmp, 'exported-work.sqlite');
    fs.writeFileSync(inner, await readZipEntry(exported, 'work.sqlite'));
    const db = new Database(inner, { readonly: true });
    try {
      assert.deepEqual(db.prepare('SELECT title FROM documents').all(), [{ title: name1 }]);
      assert.equal(db.prepare('SELECT count(*) AS n FROM access_keys').get().n, 0);
    } finally {
      db.close();
    }
  });

  await step('목록 위의 가져오기 버튼으로 그 파일을 고르면 무엇을 할지 먼저 보이고, [가져오기] 를 누르면 "(imported)" 작업이 생겨 바로 열린다', async () => {
    assert.equal(await hostEval(`document.querySelector('#homeDialog [data-home-import]').title`), '작업 가져오기(받은 파일을 여기에 끌어다 놓아도 됩니다)');
    await hostClick('#homeDialog [data-home-import]');
    await chooseFile('#homeDialog [data-import-box="Default"] [data-import-file]', exported);
    await waitFor(() => hostEval(`!!document.querySelector('#homeDialog [data-import-plan]')`), '확인 결과', 15000);
    const plan = await text('#homeDialog [data-import-plan]');
    assert.match(plan, /이 파일에는 작업물이 1개 있습니다/);
    assert.ok(plan.includes(`같은 이름의 작업물이 있어 "${name1} (imported)" 로 바꿔 넣습니다`), plan);
    assert.equal((await api('/api/documents')).length, 2, '확인만 하면 넣지 않는다');
    await shot('05-가져오기-확인');
    await hostClick('#homeDialog [data-import-go]');
    await waitFor(async () => noted(await text('#status'), `가져왔습니다: ${name1} (imported)`), '가져온 작업이 열림', 20000);
    const docs = await api('/api/documents');
    const imported = docs.find((d) => d.title === `${name1} (imported)`);
    assert.ok(imported, JSON.stringify(docs));
    assert.equal(await hostEval('documentId'), imported.id);
    assert.equal(await hostEval(`document.getElementById('homeDialog').hidden`), true);
    assert.equal(await text('#workTitle'), `${name1} (imported)`);
    await hostClick('#workOpen');
    await waitFor(async () => (await hostEval(`[...document.querySelectorAll('#homeDialog .work-name')].map((n) => n.textContent)`)).includes(`${name1} (imported)`), '목록의 가져온 작업');
    await shot('06-가져온-작업이-열림');
  });

  await step('받은 파일을 작업 열기 창에 끌어다 놓으면 놓을 곳에 테두리가 생기고, 가져오기 칸이 그 파일로 열려 확인 단계가 바로 나온다', async () => {
    await waitFor(() => hostEval(`!document.getElementById('homeDialog').hidden`), '창');
    const at = await centerOf('#homeDialog .work-list');
    const drag = (type) => send('Input.dispatchDragEvent', { type, x: at.x, y: at.y, data: { items: [], files: [exported], dragOperationsMask: 1 } });
    await drag('dragEnter');
    await drag('dragOver');
    assert.equal(await hostEval(`document.getElementById('homeDialog').classList.contains('drop-on')`), true, '끄는 동안 테두리');
    await shot('07-끌어다-놓는-중');
    await drag('drop');
    await waitFor(() => hostEval(`!!document.querySelector('#homeDialog [data-import-plan]')`), '끌어다 놓은 파일의 확인 결과', 15000);
    assert.equal(await hostEval(`document.getElementById('homeDialog').classList.contains('drop-on')`), false);
    assert.match(await text('#homeDialog [data-import-box]'), new RegExp(`고른 파일: ${path.basename(exported).replace(/[.]/g, '\\.')}`));
    assert.ok((await text('#homeDialog [data-import-plan]')).includes(`"${name1} (imported 2)" 로 바꿔 넣습니다`));
    assert.equal((await api('/api/documents')).length, 3, '놓기만 하면 넣지 않는다');
    await hostEval(`[...document.querySelectorAll('#homeDialog [data-import-plan] button')].find((b) => b.textContent === '그만두기').click(), true`);
    await hostClick('#homeClose');
    await waitFor(() => hostEval(`document.getElementById('homeDialog').hidden`), '창 닫힘');
  });

  await step('AI 의 create_document 는 종류, 이름, 확인과 취소만 있는 선택창을 띄우고, 확인으로 작업이 만들어져 열린다', async () => {
    const opened = await mcp('create_document', { title: 'AI 가 만든 작업', plugin: tree.package });
    assert.equal(opened.ok, true, JSON.stringify(opened));
    await waitFor(() => visible('#startDialog [data-start-go]'), '선택창', 15000);
    const box = await text('#startDialog');
    assert.match(box, /AI 가 새 작업을 만들려고 합니다\./);
    assert.equal(await hostEval(`document.querySelector('#startDialog [data-start-kind]').dataset.startKind`), tree.package);
    assert.ok((await text('#startDialog [data-start-kind]')).includes(tree.title));
    assert.equal(await hostEval(`document.querySelector('#startDialog [data-start-title]').value`), 'AI 가 만든 작업');
    assert.deepEqual(await hostEval(`[...document.querySelectorAll('#startDialog button')].map((b) => b.textContent)`), ['확인', '취소']);
    for (const gone of ['[data-storage]', '[data-open-folder]', '[data-open-import]', '[data-import-box]', '.st-docs', '[data-start-storage]']) {
      assert.equal(await hostEval(`!!document.querySelector('#startDialog ${gone}')`), false, gone);
    }
    assert.doesNotMatch(box, /다른 폴더 고르기|PostgreSQL|저장 장소 알아보기|전체 가져오기|이 저장소의 작업물/);
    assert.equal(await visible('#startDialog [data-start-resume]'), false);
    await shot('08-AI-선택창');
    await hostClick('#startDialog [data-start-go]');
    await waitFor(async () => (await text('#workTitle')) === 'AI 가 만든 작업' && (await hostEval(`document.getElementById('startDialog').hidden`)), '만든 작업이 열림', 15000);
    await waitFor(async () => noted(await text('#status'), '새로 만들었습니다: AI 가 만든 작업'), '상태 줄');
    // 같은 이름으로 다시 부르면 이어서 한다고 알린다. 취소하면 닫힌다
    await mcp('create_document', { title: 'AI 가 만든 작업', plugin: tree.package });
    await waitFor(() => visible('#startDialog [data-start-resume]'), '이어서 한다는 알림', 15000);
    assert.equal(await text('#startDialog [data-start-resume]'), '같은 이름의 작업이 있어 이어서 합니다.');
    assert.equal(await visible('#startDialog [data-start-kind]'), false, '이어서 하면 종류는 보이지 않는다');
    await hostClick('#startDialog [data-start-cancel]');
    await waitFor(() => hostEval(`document.getElementById('startDialog').hidden`), '취소로 닫힘');
    assert.equal((await api('/api/starts/current')).start, null);
  });

  await step('AI 가 연결하면 말풍선 버튼에 점이 붙고 title 이 "AI 연결됨: <시각>" 이며, 칸에는 연결한 때 한 줄만 있다', async () => {
    await waitFor(() => hostEval(`!document.getElementById('aiDot').hidden`), '연결된 표시');
    assert.match(await hostEval(`document.getElementById('guideOpen').title`), /^AI 연결됨: .+/);
    assert.equal(await hostEval(`document.getElementById('guideOpen').getAttribute('aria-label')`), await hostEval(`document.getElementById('guideOpen').title`));
    await hostClick('#guideOpen');
    await waitFor(() => hostEval(`document.querySelector('[data-guide-state]')?.dataset.guideState === 'connected'`), '연결한 때');
    assert.match(await text('#guideBody'), /^AI 가 .+ 에 연결했습니다\.$/);
    assert.equal(await hostEval(`!!document.querySelector('[data-guide-prompt]')`), false);
    await shot('09-AI-연결됨');
    await hostClick('#guideClose');
  });

  await step('작업 목록 아래에 저장 위치(이 컴퓨터의 aic.sqlite 경로)와 자동 백업이 없다는 글이 보이고, [사본 저장] 이 저장소 전체를 파일 하나로 저장한다(032 35.5절)', async () => {
    await hostEval(`(() => { window.__urls = []; window.showSaveFilePicker = undefined; return true; })()`);
    if (!(await visible('#homeDialog [data-home-place]'))) await hostClick('#workOpen');
    await waitFor(() => visible('#homeDialog [data-home-place]'), '저장 위치');
    const place = await text('#homeDialog [data-home-place] .home-place-text');
    assert.ok(place.startsWith('이 컴퓨터의 ') && place.endsWith('aic.sqlite'), place);
    assert.ok(place.replace(/\\/g, '/').includes(data.replace(/\\/g, '/')), `데이터 폴더의 경로가 보인다: ${place}`);
    assert.equal(await text('#homeDialog .home-place-note'), '작업물은 이 파일에만 저장되고 자동 백업은 없습니다. 다른 곳에 두거나 다른 컴퓨터로 옮기려면 사본을 저장합니다.');
    // 화면을 열지 않는 코어(AIC_NO_BROWSER)는 폴더도 열지 않으므로 그 버튼이 없다
    const buttons = await hostEval(`[...document.querySelectorAll('#homeDialog [data-home-place] button')].map((b) => b.textContent)`);
    assert.deepEqual(buttons, process.env.AIC_NO_BROWSER ? ['사본 저장'] : ['폴더 열기', '사본 저장']);
    const before = new Set(fs.readdirSync(downloads));
    await hostEval(`(() => { [...document.querySelectorAll('#homeDialog [data-home-place] button')].find((b) => b.textContent === '사본 저장').click(); return true; })()`);
    const copy = await waitFor(() => {
      const f = fs.readdirSync(downloads).find((x) => !before.has(x) && /^aic-Default-\d{8}\.sqlite$/.test(x));
      return f ? path.join(downloads, f) : null;
    }, '저장한 사본', 30000);
    assert.ok((await hostEval('window.__urls')).some((u) => u.endsWith('/export') && u.includes('/api/storages/')));
    await waitFor(async () => (await text('#status')).startsWith('사본을 저장했습니다.'), '상태 줄');
    await sleep(300);
    const db = new Database(copy, { readonly: true });
    try {
      assert.ok(db.prepare('SELECT count(*) AS n FROM documents').get().n >= 3, '저장소의 모든 작업이 든다');
    } finally {
      db.close();
    }
    await shot('12-저장-위치');
    // 다음 단계는 창이 닫힌 데서 시작한다
    await press('Escape', 'Escape', 27);
    await waitFor(async () => !(await visible('#homeDialog [data-home-place]')), '창 닫힘');
  });

  await step('/api/home 이 없는 옛 코어(404)에서도 처음 화면과 작업 열기가 그려지고, 종류 아이콘과 고친 때와 내보내기 버튼은 비어 있으며, 새 작업도 만든다', async () => {
    await hostEval(`(() => { const keep = window.fetch; window.__oldFetch = keep; window.fetch = (u, ...rest) => String(u) === '/api/home' ? Promise.resolve(new Response('{"error":"not found"}', { status: 404, headers: { 'content-type': 'application/json' } })) : keep(u, ...rest); return true; })()`);
    try {
      await hostClick('#workOpen');
      await waitFor(() => hostEval(`homeData?.legacy === true`), '옛 코어의 모양');
      const docs = await api('/api/documents');
      await waitFor(async () => (await hostEval(`document.querySelectorAll('#homeDialog [data-work-row]').length`)) === docs.length, '옛 코어의 작업 목록');
      assert.equal(await hostEval(`document.querySelectorAll('#homeDialog [data-work-export]').length`), 0, '내보내기 버튼이 없다');
      assert.equal(await hostEval(`document.querySelectorAll('#homeDialog .work-when').length`), 0, '고친 때가 없다');
      assert.equal(await hostEval(`document.querySelectorAll('#homeDialog .work-row .kind-icon.blank').length`), docs.length, '작업의 종류 아이콘은 비운다');
      assert.equal(await hostEval(`document.querySelectorAll('#homeDialog [data-kind] img').length`), 0, '종류 아이콘 그림이 없다');
      // [그 외 플러그인] 을 펼친 것은 이 화면에 남는다. 앞 단계가 Tree 를 고르려고 펼쳤으면(종류가 여덟 개보다 많을 때) 접고 센다
      if ((await hostEval(`document.querySelector('#homeDialog [data-more-kinds]')?.getAttribute('aria-expanded')`)) === 'true') await hostClick('#homeDialog [data-more-kinds]');
      await waitFor(async () => (await hostEval(`document.querySelectorAll('#homeDialog [data-kind]').length`)) === Math.min(8, kinds.length), `옛 코어의 종류 아이콘 ${Math.min(8, kinds.length)}개`).catch(async (e) => {
        throw new Error(`${e.message}, 지금 ${await hostEval(`document.querySelectorAll('#homeDialog [data-kind]').length`)}개`);
      });
      await shot('10-옛-코어');
      const legacyTree = await hostEval(`homeData.plugins.find((p) => p.package === ${JSON.stringify(tree.package)})?.package ?? null`);
      assert.equal(legacyTree, tree.package);
      if (!(await hostEval(`!!document.querySelector('#homeDialog [data-kind="${tree.package}"]')`))) await hostClick('#homeDialog [data-more-kinds]');
      await hostClick(`#homeDialog [data-kind="${tree.package}"]`);
      await waitFor(() => hostEval(`document.activeElement?.matches('#homeDialog [data-home-field="title"]')`), '이름 칸');
      await hostEval(`document.querySelector('#homeDialog [data-home-field="title"]').select(), true`);
      await send('Input.insertText', { text: '옛 코어에서 만든 작업' });
      await press('Enter');
      await waitFor(async () => (await text('#workTitle')) === '옛 코어에서 만든 작업', '옛 코어에서 만든 작업이 열림', 15000);
    } finally {
      // 실패해도 다음 단계가 옛 코어의 모양과 열린 창을 이어받지 않게 되돌린다
      await hostEval(`(window.fetch = window.__oldFetch, homeDataKey = null, true)`);
      await hostEval(`(closeHomeDialog(false), true)`).catch(() => undefined);
    }
  });

  await step('좁은 창과 어두운 화면에서 작업 열기 창이 가로로 넘치지 않는다', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: false });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await hostClick('#workOpen');
    await waitFor(() => visible('#homeDialog [data-work-row]'), '창');
    await sleep(300);
    const over = await hostEval(`Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, document.querySelector('#homeDialog .box').scrollWidth - document.querySelector('#homeDialog .box').clientWidth)`);
    assert.ok(over <= 0, `가로로 ${over}px 넘친다`);
    await shot('11-좁은-어두운');
    await hostClick('#homeClose');
    await send('Emulation.setEmulatedMedia', { features: [] });
    await send('Emulation.setDeviceMetricsOverride', WIDE);
  });

  await step('화면에 스크립트 오류가 없다', async () => {
    assert.deepEqual(problems, []);
  });
} catch (e) {
  exitCode = 1;
  console.log(`중단: ${e.stack ?? e.message}`);
} finally {
  console.log(`\n${results.filter((r) => r.startsWith('통과')).length} 통과, ${results.filter((r) => r.startsWith('실패')).length} 실패. 화면 사진: ${shots}`);
  await finish();
}
