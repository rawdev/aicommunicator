// 저장소 전체 내보내기와 가져오기(032 2.3절 6번)를 실제 브라우저로 본다. npm test 에는 넣지 않는다.
//   node tests/browser/storage-transfer.check.mjs
// aic start(소스)로 코어를 켜고, 전체 설정의 [전체 내보내기] 로 파일을 내려받은 뒤 같은 파일을 [전체 가져오기] 로 올린다. 처음 화면의
// 작업 목록 위의 가져오기 버튼으로도 넣는다. Edge 나 Chrome 이 필요하다. 다른 곳에 있으면 AIC_BROWSER 에 경로를 적는다. 포트는
// AIC_PORT(기본 4397)와 그다음 번호(브라우저 조종)를 쓴다. 화면 사진은 AIC_SHOTS 폴더에 남긴다.
// 2026-11-25 에 작업 시작의 선택창에서 저장 장소 고르기와 [전체 가져오기] 를 뺐다(032 35.2절 6번). 선택창에서 보던 것은 작업 목록 위의
// 가져오기 버튼과 전체 설정의 [폴더 더하기] 에서 본다.
import '../test-env.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const Database = createRequire(import.meta.url)('better-sqlite3');
const PORT = Number(process.env.AIC_PORT ?? 4397);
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-transfer-check-'));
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
async function hostClick(selector) {
  // 보이는 것을 누른다. 닫힌 창에 남은 옛 버튼을 누르면 (0, 0) 을 눌러 막 연 창의 바깥을 누른 것이 된다
  await waitFor(() => hostEval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && el.getClientRects().length > 0; })()`), selector);
  const p = await hostEval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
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

try {
  await waitFor(() => fs.existsSync(path.join(data, 'keys.json')) && coreOut.includes('Press Ctrl+C to stop.'), '코어', 60000);
  const keys = JSON.parse(fs.readFileSync(path.join(data, 'keys.json'), 'utf8'));
  const api = async (p, body) => {
    const res = await fetch(`${U}${p}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${keys.human}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return res.json();
  };
  // 작업물 하나와 메모 하나
  const made = await api('/api/documents', { title: '내보낼 작업', plugin: 'aic.tree' });
  assert.ok(made.documentId, JSON.stringify(made));
  const added = await api(`/api/documents/${made.documentId}/operations`, { requestId: 'check-1', base: made.revision, steps: [{ op: 'node.add', as: '$r', input: { title: '뿌리' } }, { op: 'core.memo.add', input: { text: '메모 하나' } }] });
  assert.equal(added.ok, true, JSON.stringify(added));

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
  await waitFor(() => hostEval(`document.getElementById('status').textContent !== '연결하는 중'`), '화면');
  // AI 에게 처음 할 말 칸은 이 확인과 상관없으므로 닫는다
  await hostEval(`(() => { const b = document.getElementById('guideClose'); if (b && !document.getElementById('guidePanel').hidden) b.click(); return true; })()`);
  const text = (selector) => hostEval(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);
  const titleOf = (selector) => hostEval(`document.querySelector(${JSON.stringify(selector)})?.title ?? ''`);
  /**
   * 전체 설정을 열고 새로 그릴 때까지 기다린다. 설정은 열 때 저장소 목록을 다시 읽고 다시 그리는데, 닫힌 창에 남은 옛 내용을 누르는 사이에
   * 다시 그려지면 그 누름이 창 바깥을 누른 것이 되어 창이 닫힌다.
   */
  const openSettingsFresh = async () => {
    await hostEval(`(document.querySelector('#settingsBody > div')?.setAttribute('data-stale', ''), true)`);
    await hostClick('#settingsOpen');
    await waitFor(() => hostEval(`!!document.querySelector('#settingsBody > div:not([data-stale])')`), '새로 그린 설정');
  };
  let exported = '';

  await step('전체 설정의 기본 저장소 줄에 [전체 내보내기] 와 [전체 가져오기] 가 있고, 무엇을 하는지 적혀 있다', async () => {
    await hostClick('#settingsOpen');
    await waitFor(() => hostEval(`!!document.querySelector('[data-export-storage="Default"]')`), '[전체 내보내기]');
    // 저장소 줄의 버튼은 아이콘이고 하는 일은 title 에, 설명 글은 ? 버튼의 칸에 있다(rawdev 2026-11-27)
    assert.match(await titleOf('[data-export-storage="Default"]'), /^전체 내보내기: /);
    assert.match(await titleOf('[data-import-storage="Default"]'), /^전체 가져오기: /);
    await hostClick('#settingsDialog [data-storage-help-open]');
    await waitFor(() => hostEval(`!!document.querySelector('#settingsDialog [data-storage-help]')`), '저장 장소 알아보기');
    assert.match(await text('#settingsDialog [data-storage-help]'), /저장소 줄의 내보내기 버튼은 그 저장소의 작업물을 모두 파일 하나\(\.sqlite\)로 받고/);
    await hostClick('#settingsDialog [data-storage-help-open]');
    await shot('01-설정의-버튼');
  });

  await step('[전체 내보내기] 는 먼저 저장할 곳을 묻고, 취소하면 아무것도 하지 않으며, 고르면 그 파일에 쓴다', async () => {
    // 실제 창은 headless 에서 답할 수 없으므로 같은 모양의 가짜로 바꾼다
    await hostEval(`(() => {
      window.__pick = { asked: [], bytes: 0, answer: 'cancel' };
      window.showSaveFilePicker = async (opts) => {
        window.__pick.asked.push(opts.suggestedName);
        if (window.__pick.answer === 'cancel') throw new DOMException('취소', 'AbortError');
        return { name: '고른-이름.sqlite', createWritable: async () => ({ write: async (b) => { window.__pick.bytes += b.size; }, close: async () => {} }) };
      };
      return true;
    })()`);
    await hostClick('[data-export-storage="Default"]');
    await waitFor(() => hostEval(`window.__pick.asked.length === 1`), '저장할 곳을 묻는 창');
    assert.match(await hostEval(`window.__pick.asked[0]`), /^aic-Default-\d{8}\.sqlite$/);
    await sleep(500);
    assert.match(await titleOf('[data-export-storage="Default"]'), /^전체 내보내기: /);
    assert.doesNotMatch(await text('[data-storage-row="Default"]'), /만드는 중|내보냈습니다/);
    await hostEval(`(window.__pick.answer = 'file', true)`);
    await hostClick('[data-export-storage="Default"]');
    await waitFor(async () => /내보냈습니다/.test(await text('[data-storage-row="Default"]')), '내보냈다는 글', 20000);
    assert.match(await text('[data-storage-row="Default"]'), /고른 곳에 고른-이름\.sqlite 로 저장했습니다/);
    assert.ok((await hostEval(`window.__pick.bytes`)) > 0);
    assert.equal(fs.readdirSync(downloads).filter((x) => x.endsWith('.sqlite')).length, 0);
  });

  await step('저장할 곳을 묻는 창이 없는 브라우저에서는 [전체 내보내기] 가 .sqlite 파일을 내려받고, 그 안에 작업물이 있으며 접속 키는 없다', async () => {
    await hostEval(`(window.showSaveFilePicker = undefined, true)`);
    await hostClick('[data-export-storage="Default"]');
    exported = await waitFor(() => {
      const f = fs.readdirSync(downloads).find((x) => x.endsWith('.sqlite'));
      return f ? path.join(downloads, f) : null;
    }, '내려받은 파일', 20000);
    assert.match(path.basename(exported), /^aic-Default-\d{8}\.sqlite$/);
    await waitFor(async () => /내려받기 폴더에 aic-Default-\d{8}\.sqlite 로 저장했습니다/.test(await text('[data-storage-row="Default"]')), '내보냈다는 글');
    assert.match(await text('[data-storage-row="Default"]'), /작업물 1개/);
    const db = new Database(exported, { readonly: true });
    try {
      assert.deepEqual(db.prepare('SELECT title FROM documents').all(), [{ title: '내보낼 작업' }]);
      assert.equal(db.prepare('SELECT count(*) AS n FROM access_keys').get().n, 0);
    } finally {
      db.close();
    }
    await shot('02-내보냄');
  });

  await step('[전체 가져오기] 에서 파일을 고르면 먼저 무엇을 할지 보이고, [가져오기] 를 눌러야 더한다. 같은 이름이면 (imported) 을 붙인다', async () => {
    await hostClick('[data-import-storage="Default"]');
    await chooseFile('[data-import-box="Default"] [data-import-file]', exported);
    await waitFor(() => hostEval(`!!document.querySelector('[data-import-plan]')`), '확인 결과', 15000);
    const plan = await text('[data-import-plan]');
    assert.match(plan, /이 파일에는 작업물이 1개 있습니다/);
    assert.match(plan, /같은 이름의 작업물이 있어 "내보낼 작업 \(imported\)" 로 바꿔 넣습니다/);
    assert.equal((await api('/api/documents')).length, 1, '확인만 하면 아무것도 넣지 않는다');
    await shot('03-가져오기-확인');
    await hostClick('[data-import-go]');
    await waitFor(() => hostEval(`!!document.querySelector('[data-import-result]')`), '가져온 결과', 15000);
    assert.match(await text('[data-import-result]'), /가져왔습니다\. 작업물 1개를 이 저장소에 더했습니다/);
    const titles = (await api('/api/documents')).map((d) => d.title).sort();
    assert.deepEqual(titles, ['내보낼 작업', '내보낼 작업 (imported)']);
    await shot('04-가져옴');
    // 작업 열기 목록에도 바로 나온다
    await hostClick('#settingsClose');
    await hostClick('#workOpen');
    await waitFor(async () => (await hostEval(`[...document.querySelectorAll('#homeDialog .work-name')].map((n) => n.textContent)`)).includes('내보낼 작업 (imported)'), '작업 열기 목록');
    await shot('04b-작업-목록');
  });

  await step('작업 목록 위의 가져오기 버튼으로 같은 파일을 넣으면 무엇을 할지 먼저 보이고, 가져온 작업이 하나이므로 그 작업이 바로 열린다', async () => {
    await hostClick('#homeDialog [data-home-import]');
    await chooseFile('#homeDialog [data-import-box="Default"] [data-import-file]', exported);
    await waitFor(() => hostEval(`!!document.querySelector('#homeDialog [data-import-plan]')`), '작업 목록의 확인 결과', 15000);
    assert.match(await text('#homeDialog [data-import-plan]'), /내보낼 작업 \(imported 2\)/);
    await shot('05-작업-목록의-가져오기');
    await hostClick('#homeDialog [data-import-go]');
    await waitFor(async () => (await text('#workTitle')) === '내보낼 작업 (imported 2)', '가져온 작업이 열림', 15000);
    assert.equal(await hostEval(`document.getElementById('homeDialog').hidden`), true);
    assert.match(await text('#status'), /^가져왔습니다: 내보낼 작업 \(imported 2\)/);
  });

  await step('내보낸 파일만 있는 폴더를 전체 설정의 [폴더 더하기] 로 열면 빈 저장소를 만들기 전에 알리고, [전체 가져오기로 넣기] 로 기본 저장소의 가져오기 칸을 연다', async () => {
    await openSettingsFresh();
    assert.match(await text('#settingsDialog [data-storage-row="Default"]'), /작업물 3개/);
    await hostClick('#settingsDialog [data-add-folder]');
    // 처음 목록(집 폴더와 드라이브)을 다 읽은 뒤에 경로를 적는다. 늦게 온 처음 목록이 적은 경로의 목록을 덮지 않게 한다. 코어는 드라이브와
    // 동기화 폴더를 멈춘 채 살펴서, 이 컴퓨터에서는 새로 켠 코어의 첫 목록이 10초를 넘기도 한다(2026-11-25)
    await waitFor(() => hostEval(`!!document.querySelector('#settingsDialog [data-folder-picker] .st-folders')`), '폴더 고르기 칸의 처음 목록', 60000);
    // 코어는 홈 폴더를 kind 로 알리고 화면이 고른 언어의 이름을 보인다. 폴더를 열지 못한 까닭도 화면의 언어다(999 4.2절)
    const roots = await hostEval(`[...document.querySelectorAll('#settingsDialog [data-folder-picker] .st-roots button')].map((b) => b.textContent)`);
    assert.equal(roots[0], '홈 폴더', JSON.stringify(roots));
    const typePath = (p) => hostEval(`(() => { const i = document.querySelector('#settingsDialog [data-folder-picker] input'); i.value = ${JSON.stringify(p)}; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`);
    const nowhere = path.join(tmp, '없는 폴더');
    await typePath(nowhere);
    await waitFor(async () => (await text('#settingsDialog [data-folder-picker] .warn-text')) === `폴더 ${nowhere} 을 열지 못했습니다. 경로를 확인하세요`, '폴더를 열지 못한 까닭', 30000);
    await typePath(downloads);
    await waitFor(() => hostEval(`!!document.querySelector('#settingsDialog [data-exported-note]')`), '내보낸 파일 알림', 30000);
    assert.match(await text('#settingsDialog [data-exported-note]'), new RegExp(`대신 ${path.basename(exported).replace(/[.]/g, '\\.')} 이 있습니다`));
    assert.equal(await text('#settingsDialog [data-use-folder]'), '빈 저장소로 이 폴더 쓰기');
    await shot('06-내보낸-파일-폴더');
    await hostClick('#settingsDialog [data-exported-import]');
    await waitFor(() => hostEval(`!!document.querySelector('#settingsDialog [data-import-box="Default"] [data-import-file]')`), '가져오기 칸');
    assert.equal(await hostEval(`!!document.querySelector('#settingsDialog [data-folder-picker]')`), false);
  });

  await step('좁은 창과 어두운 화면에서 가로로 넘치지 않는다', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: false });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await sleep(300);
    // 작업 목록 창(가져오기 칸을 연 채)
    await hostClick('#settingsClose');
    await hostClick('#workOpen');
    await hostClick('#homeDialog [data-home-import]');
    await waitFor(() => hostEval(`!!document.querySelector('#homeDialog [data-import-box]')`), '작업 목록의 가져오기 칸');
    await sleep(200);
    const over = await hostEval(`Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, document.querySelector('#homeDialog .box').scrollWidth - document.querySelector('#homeDialog .box').clientWidth)`);
    assert.ok(over <= 0, `작업 목록 창이 가로로 ${over}px 넘친다`);
    await shot('06b-좁은-어두운-작업-목록');
    // 작업 목록 창이 닫힌 뒤에 설정을 연다. 창이 위에 있으면 설정 버튼이 가려진다
    await hostClick('#homeClose');
    await waitFor(() => hostEval(`document.getElementById('homeDialog').hidden`), '작업 목록 창 닫힘');
    await openSettingsFresh();
    assert.match(await text('#settingsDialog [data-storage-row="Default"]'), /작업물 3개/);
    await hostClick('#settingsDialog [data-import-storage="Default"]');
    await waitFor(() => hostEval(`(() => { const el = document.querySelector('#settingsDialog [data-import-box="Default"]'); return !!el && el.offsetParent !== null; })()`), '설정의 가져오기 칸');
    await sleep(200);
    const over2 = await hostEval(`Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, document.querySelector('#settingsDialog .box').scrollWidth - document.querySelector('#settingsDialog .box').clientWidth)`);
    assert.ok(over2 <= 0, `설정 창이 가로로 ${over2}px 넘친다`);
    await shot('07-좁은-어두운-설정');
    await send('Emulation.setEmulatedMedia', { features: [] });
    await send('Emulation.setDeviceMetricsOverride', WIDE);
  });

  await step('AIC 파일이 아닌 파일을 고르면 넣지 않고 까닭을 보인다', async () => {
    const junk = path.join(tmp, 'junk.sqlite');
    fs.writeFileSync(junk, '파일이 아님');
    await chooseFile('#settingsDialog [data-import-box="Default"] [data-import-file]', junk);
    await waitFor(async () => /이 파일은 가져올 수 없습니다/.test(await text('#settingsDialog [data-import-box="Default"]')), '거절 글', 15000);
    // 코어의 영어 글이 아니라 까닭(not_aic_file)으로 만든 화면의 언어의 글이다(999 4.2절)
    assert.match(await text('#settingsDialog [data-import-box="Default"]'), /이 파일은 가져올 수 없습니다: AIC 저장소 파일이 아닙니다\. \[전체 내보내기\] 나 aic export 로 만든 파일을 고르세요/);
    await shot('08-거절');
    assert.equal(await hostEval(`!!document.querySelector('[data-import-go]')`), false);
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
