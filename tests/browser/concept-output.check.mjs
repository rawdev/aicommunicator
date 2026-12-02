// 실제 호스트 화면과 실제 코어로 개념 화면 선택과 출력 저장을 돌려 본다(032 30절). npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/concept-output.check.mjs
// HTML 디자인 플러그인 화면을 호스트 안에 띄워 그린 기준 알림을 받은 뒤, 호스트의 부름(capabilities, shareSelection,
// reportMeasurement, saveOutput)을 화면이 부르는 것과 같이 부른다. 저장한 파일이 이 창에서 내려받아지는지도 본다.
// Edge 나 Chrome 이 필요하다. 다른 곳에 있으면 AIC_BROWSER 에 경로를 적는다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, PluginRunner } from '../../packages/core/src/index.ts';
import { startCoreServer } from '../../packages/core/src/host/server.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.AIC_PORT ?? 4431);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-concept-output-'));
const downloads = path.join(tmp, 'downloads');
fs.mkdirSync(downloads);

const browserPath = [
  process.env.AIC_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean).find((p) => fs.existsSync(p));
if (!browserPath) {
  console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다');
  process.exit(2);
}

// ---- 코어 ----
const runner = await PluginRunner.create();
const html = runner.load(path.join(root, 'packages/plugin-html-design'));
const plugins = new Map([[html.manifest.id, html]]);
const storage = await openStorage('sqlite::memory:');
const auth = new Auth(storage);
await auth.ensureDefaults();
const humanKey = await auth.issue(HUMAN_ID);
const engine = new Engine(storage, runner, plugins);
const ai = { documentId: '', participant: AI_ID, tool: { name: 'check' } };
const made = await engine.createDocument(ai, { title: '디자인 확인', plugin: 'aic.html-design' });
const doc = made.documentId;
const started = await engine.apply({ ...ai, documentId: doc }, { requestId: 'start', base: made.revision, steps: [{ op: 'page.start', input: { sample: 'photo-first', reason: '사진이 먼저 보인다' } }] });
assert.equal(started.ok, true, JSON.stringify(started));
// html-design 0.3.0 부터 요소는 번호(data-aic-key)로 가리키고, 선택이 걸친 record 는 그 요소가 든 덩어리(block)다
// (tests/e2e/concept-selection.test.ts 와 같다)
const cta = 'cta';
let ctaBlock = null;
await storage.transaction(doc, async (tx) => {
  for (const c of await tx.changesOfType('block')) if (c.after?.html?.includes(`data-aic-key="${cta}"`)) ctaBlock = c.record;
});
assert.ok(ctaBlock, `요소 ${cta} 가 든 덩어리가 없다`);
const server = await startCoreServer({ engine, auth, plugins, port: PORT });

// ---- 브라우저 ----
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, 'about:blank'], { stdio: 'ignore' });
let list;
for (let i = 0; i < 150; i += 1) {
  try {
    list = await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json();
    if (list.find((t) => t.type === 'page')) break;
  } catch {}
  await sleep(100);
}
const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let seq = 0;
const waits = new Map();
const problems = [];
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const i = (seq += 1);
  waits.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
  ws.send(JSON.stringify({ id: i, method, params }));
});
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) { waits.get(m.id)?.(m); waits.delete(m.id); return; }
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
};
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
async function waitFor(expression, what, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await evaluate(expression).catch(() => false)) return;
    if (Date.now() > end) throw new Error(`기다리다 끝남: ${what}`);
    await sleep(100);
  }
}

const results = [];
const step = async (name, fn) => {
  await fn();
  results.push(name);
  console.log(`통과: ${name}`);
};

try {
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true });
  await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });

  await step('플러그인 화면이 그리고 그린 기준을 알린다', async () => {
    await waitFor('renderedRevs.size > 0 && drawnRev !== null', '그린 기준 알림');
  });

  await step('capabilities 에 개념 화면 선택과 html, svg 출력이 있다', async () => {
    const caps = await evaluate('METHODS.capabilities()');
    assert.equal(caps.conceptSelection, true, JSON.stringify(caps));
    // HTML 디자인은 html 과 svg 를 낸다(tests/e2e/concept-selection.test.ts 와 같다)
    assert.deepEqual(caps.output, ['html', 'svg']);
  });

  const base = await evaluate('drawnRev');
  const payload = { format: 'aic.html-design/selection-1', page: 'pg1', sample: { id: 'photo-first', version: '1' }, plugin: '0.1.0', renderer: 'srcdoc iframe', rev: base, viewport: { width: 390, height: 760 }, state: { open: [] }, kind: 'element', element: cta, path: [cta], labels: { [cta]: '버튼' }, texts: { [cta]: '자세히 보기' }, measured: { [cta]: { x: 16, y: 600, width: 130, height: 48, lines: 1 } } };
  let selection = null;

  await step('그리지 않은 기준의 선택은 호스트가 보내지 않는다', async () => {
    const msg = await evaluate(`METHODS.shareSelection(${JSON.stringify({ base: 'r999', role: 'change', said: '', payload, records: [ctaBlock] })}).then(() => 'sent', (e) => e.message)`);
    assert.match(msg, /그렸다고 알린 revision 이 아닙니다/);
  });

  await step('그린 기준의 선택은 코어에 보관되어 AI 의 지금 선택이 된다', async () => {
    const out = await evaluate(`METHODS.shareSelection(${JSON.stringify({ base, role: 'change', said: '이 버튼만', payload, records: [ctaBlock] })})`);
    assert.equal(out.ok, true, JSON.stringify(out));
    selection = out.selection;
    const row = await storage.transaction(doc, (tx) => tx.currentConceptSelection(HUMAN_ID));
    assert.equal(row?.id, selection);
    assert.equal(row?.said, '이 버튼만');
  });

  await step('다시 잰 값은 그린 기준일 때만 보낸다', async () => {
    const bad = await evaluate(`METHODS.reportMeasurement(${JSON.stringify({ selection, payload: { rev: 'r999', measured: {} } })}).then(() => 'sent', (e) => e.message)`);
    assert.match(bad, /그렸다고 알린 revision 이 아닙니다/);
    const out = await evaluate(`METHODS.reportMeasurement(${JSON.stringify({ selection, payload: { rev: base, viewport: { width: 390, height: 760 }, state: { open: [] }, renderer: 'srcdoc iframe', measured: {} } })})`);
    assert.deepEqual(out, { ok: true });
  });

  await step('저장하면 결과물 탭 목록에 남고 이 창에서 같은 바이트의 파일이 내려받아진다', async () => {
    const out = await evaluate(`METHODS.saveOutput(${JSON.stringify({ base, format: 'html' })})`);
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.fileName, 'photo-first.html');
    const file = path.join(downloads, out.fileName);
    for (let i = 0; i < 100 && !fs.existsSync(file); i += 1) await sleep(100);
    assert.ok(fs.existsSync(file), '내려받은 파일이 없다');
    const got = fs.readFileSync(file, 'utf8');
    const want = await (await fetch(`${server.url}/api/documents/${doc}/outputs/${out.output}/file`, { headers: { authorization: `Bearer ${humanKey}` } })).text();
    assert.equal(got, want);
    assert.match(got, /^<!doctype html>/);
    await waitFor(`document.querySelectorAll('#outputList [data-output]').length === 1`, '파일 목록');
  });

  assert.deepEqual(problems, [], `브라우저 오류: ${problems.join(' / ')}`);
  console.log(`모두 통과(${results.length}단계)`);
} finally {
  ws.close();
  browser.kill();
  await server.close();
  await storage.close();
  await sleep(300);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
