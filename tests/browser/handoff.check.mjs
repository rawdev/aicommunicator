// 다른 컴퓨터에서 이어 하기 묶음(draft_work_handoff.md)을 실제 브라우저로 본다. npm test 에는 넣지 않는다.
//   node tests/browser/handoff.check.mjs
// 빈 데이터 폴더로 aic start(소스)를 켜고, SQLite 저장소의 작업에 작업 폴더를 정해 파일을 둔 뒤, 처음 화면의 작업 줄의 내보내기 버튼에서
// [다른 컴퓨터에서 이어 하기] 를 골라 묶음을 저장한다. 같은 묶음을 작업 목록 위의 가져오기 버튼으로 넣어 확인 단계(새 파일 수, 풀 폴더)를 보고,
// 풀 폴더를 바꿔 다시 확인한 뒤 가져온다. 비밀번호 칸은 서버 DB 가 있어야 하므로 여기서는 보지 않는다(tests/e2e/handoff.test.ts 가 API 로 본다).
// Edge 나 Chrome 이 필요하다. 다른 곳에 있으면 AIC_BROWSER 에 경로를 적는다. 포트는 AIC_PORT(기본 4521)와 그다음 번호(브라우저 조종)를 쓴다.
// 화면 사진은 AIC_SHOTS 폴더에 남긴다.
import '../test-env.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { register } from 'tsx/esm/api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// 저장한 묶음(zip)은 코어의 읽기(bundle.ts)로 연다. 이 파일은 node 로 바로 돌리므로 그 .ts 만 tsx 로 읽는다
register();
const { indexZip } = await import('../../packages/core/src/store/bundle.ts');
const PORT = Number(process.env.AIC_PORT ?? 4521);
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-handoff-check-'));
const data = path.join(tmp, 'data');
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(shots, { recursive: true });
const core = spawn(process.execPath, ['--import', 'tsx', 'packages/cli/src/aic.ts', 'start', '--port', String(PORT), '--data', data], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, AIC_LANG: 'ko' } });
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
/** 글 칸에 값을 넣는다. 사람이 친 것처럼 input 이 일어난다. */
const typeInto = (selector, value) =>
  hostEval(`(() => { const i = document.querySelector(${JSON.stringify(selector)}); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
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
  // 작업 하나와 그 작업 폴더. 보통 파일 둘, 비밀 파일 하나, 점으로 시작하는 폴더 하나
  const made = await api('/api/documents', { title: '이어 할 작업', plugin: 'aic.tree' });
  assert.ok(made.documentId, JSON.stringify(made));
  const folderA = path.join(tmp, 'work-a');
  const set = await api(`/api/documents/${made.documentId}/folder`, { path: folderA });
  assert.equal(set.ok, true, JSON.stringify(set));
  fs.writeFileSync(path.join(folderA, 'notes.txt'), '메모 파일\n');
  fs.mkdirSync(path.join(folderA, 'media'), { recursive: true });
  fs.writeFileSync(path.join(folderA, 'media', 'clip.mp4'), Buffer.alloc(300_000, 7));
  fs.writeFileSync(path.join(folderA, '.env'), 'TOKEN=x\n');
  fs.mkdirSync(path.join(folderA, '.git'), { recursive: true });
  fs.writeFileSync(path.join(folderA, '.git', 'config'), '[core]\n');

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
  await send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${U}/#key=${keys.human}` });
  await waitFor(() => hostEval(`document.getElementById('status').textContent !== '연결하는 중'`), '화면');
  await hostEval(`(() => { const b = document.getElementById('guideClose'); if (b && !document.getElementById('guidePanel').hidden) b.click(); return true; })()`);
  const text = (selector) => hostEval(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);
  const bundle = path.join(tmp, 'bundle.zip');

  await step('작업 줄의 내보내기에서 [다른 컴퓨터에서 이어 하기] 를 고르면 묶음 이름을 묻고, 고른 파일에 흘려 쓰고, 넣은 수와 뺀 것을 알린다', async () => {
    // 실제 창은 headless 에서 답할 수 없으므로 같은 모양의 가짜로 바꾼다. 받은 조각을 모아 둔다
    await hostEval(`(() => {
      window.__pick = { asked: [], chunks: [], closed: false };
      window.showSaveFilePicker = async (opts) => {
        window.__pick.asked.push(opts.suggestedName);
        return { name: opts.suggestedName, createWritable: async () => new WritableStream({ write: (c) => { window.__pick.chunks.push(c); }, close: () => { window.__pick.closed = true; } }) };
      };
      return true;
    })()`);
    await hostClick('#workOpen');
    await waitFor(() => hostEval(`!!document.querySelector('#homeDialog [data-work-export="${made.documentId}"]')`), '내보내기 버튼');
    await sleep(500);
    await hostClick(`#homeDialog [data-work-export="${made.documentId}"]`);
    await waitFor(() => hostEval(`!!document.querySelector('#dialogExtra [data-export-kind="handoff"]')`), '내보낼 종류를 묻는 창');
    assert.match(await text('#dialogExtra'), /다른 사람에게 사본 건네기/);
    assert.match(await text('#dialogExtra'), /호스트와 사용자 이름이 묶음에 들어갑니다/);
    await shot('01-내보낼-종류');
    await hostClick('#dialogExtra [data-export-kind="handoff"]');
    await hostClick('#dialogOk');
    await waitFor(() => hostEval('window.__pick.closed'), '묶음을 다 씀', 30000);
    assert.match(await hostEval('window.__pick.asked[0]'), /^aic-이어 할 작업-handoff-\d{8}\.zip$/);
    const b64 = await hostEval(`(async () => { const b = new Blob(window.__pick.chunks); const u = new Uint8Array(await b.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); })()`);
    fs.writeFileSync(bundle, Buffer.from(b64, 'base64'));
    const names = (await indexZip(bundle)).map((e) => e.name).sort();
    assert.ok(names.includes('handoff.json') && names.includes('README.txt') && names.includes('work.sqlite'), JSON.stringify(names));
    assert.ok(names.includes('folder/notes.txt') && names.includes('folder/media/clip.mp4'), JSON.stringify(names));
    assert.ok(!names.some((n) => n.includes('.env') || n.includes('.git/')), JSON.stringify(names));
    await waitFor(async () => (await text('#status')).startsWith('다른 컴퓨터에서 이어 할 묶음을 저장했습니다: 이어 할 작업.'), '상태 줄');
    const status = await text('#status');
    assert.match(status, /작업 폴더의 파일 \d+개\([^)]+\)를 담았습니다/);
    assert.match(status, /넣지 않은 것: 키나 비밀번호가 들 수 있는 파일 1개, 점으로 시작하는 폴더\(\.git 같은 것\) 1개\./);
    assert.match(status, /SQLite 저장소의 작업이라 작업의 사본\(work\.sqlite\)도 담았습니다/);
    await shot('02-내보냄');
  });

  await step('작업 목록 위의 가져오기 버튼으로 묶음을 고르면 확인 단계를 보이고, 풀 폴더를 바꿔 다시 확인한 뒤 가져오면 그 작업이 열리고 폴더에 파일이 풀린다', async () => {
    // 내보낸 뒤에도 처음 화면이 열려 있다. 닫혔으면 다시 연다
    if (await hostEval(`document.getElementById('homeDialog').hidden`)) await hostClick('#workOpen');
    await hostClick('#homeDialog [data-home-import]');
    await chooseFile('#homeDialog [data-import-box="Default"] [data-import-file]', bundle);
    await waitFor(() => hostEval(`!!document.querySelector('#homeDialog [data-handoff-plan]')`), '확인 단계', 20000);
    const plan = await text('#homeDialog [data-handoff-plan]');
    assert.match(plan, /다른 컴퓨터에서 이어 할 작업 "이어 할 작업" 의 묶음입니다/);
    assert.match(plan, /SQLite 저장소의 작업이라 이 컴퓨터의 기본 저장소에 새 사본으로 넣습니다/);
    assert.equal(await hostEval(`!!document.querySelector('#homeDialog [data-handoff-password]')`), false, 'SQLite 작업은 비밀번호를 묻지 않는다');
    await shot('03-확인-단계');
    // 이 작업의 폴더(work-a)는 다른 작업의 폴더라 쓰지 않는다(새 사본은 다른 작업이다)
    await typeInto('#homeDialog [data-handoff-folder]', folderA);
    await hostClick('#homeDialog [data-handoff-recheck]');
    await waitFor(() => hostEval(`document.querySelector('#homeDialog [data-handoff-folder-problem]')?.getAttribute('data-handoff-folder-problem') === 'folder_nested'`), '다른 작업의 폴더를 거절함', 15000);
    assert.equal(await hostEval(`document.querySelector('#homeDialog [data-handoff-go]').disabled`), true);
    const folderB = path.join(tmp, 'work-b');
    await typeInto('#homeDialog [data-handoff-folder]', folderB);
    await hostClick('#homeDialog [data-handoff-recheck]');
    await waitFor(async () => /새 파일 2개, 같은 파일 0개, 내용이 다른 파일 0개/.test(await text('#homeDialog [data-handoff-counts]')), '새 파일의 수', 15000);
    await hostClick('#homeDialog [data-handoff-go]');
    // 같은 코어에 같은 이름의 작업이 있어 새 사본의 이름 뒤에 (imported) 가 붙는다
    await waitFor(async () => (await text('#status')).startsWith('가져왔습니다: 이어 할 작업 (imported)'), '가져온 작업이 열림', 30000);
    assert.equal(await text('#workTitle'), '이어 할 작업 (imported)');
    assert.match(await text('#status'), / 작업 폴더의 파일 \d+개를 .*work-b 에 풀었습니다\./);
    assert.equal(fs.readFileSync(path.join(folderB, 'notes.txt'), 'utf8'), '메모 파일\n');
    assert.equal(fs.statSync(path.join(folderB, 'media', 'clip.mp4')).size, 300_000);
    assert.equal(fs.existsSync(path.join(folderB, '.env')), false);
    assert.equal(fs.existsSync(path.join(folderB, '.git')), false);
    // 올린 묶음은 가져온 뒤 지운다
    assert.deepEqual(fs.readdirSync(path.join(data, 'handoff-uploads')), []);
    await shot('04-가져옴');
  });

  await step('화면에 잡히지 않은 오류가 없다', async () => {
    assert.deepEqual(problems, []);
  });
} catch (e) {
  exitCode = 1;
  console.log(`실패  ${e.message}`);
} finally {
  console.log(`\n${results.filter((r) => r.startsWith('통과')).length}/${results.length} 통과`);
  console.log(`화면 사진: ${shots}`);
  await finish();
}
