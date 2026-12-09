// 실제 코어와 실제 호스트 화면으로 표와 차트 화면을 눌러 본다. npm test 에는 넣지 않는다.
//   AIC_NO_BROWSER=1 node --import tsx packages/plugin-table/check/core.check.mjs
// 코어는 이 프로세스 안에서 임시 data 폴더의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다. 포트는 AIC_PORT, 기본 4561 과 그 다음).
// 작업 폴더를 쓰므로(engine.workFolders) 화면의 downloadFile 과 saveOutput 이 파일을 이 화면의 폴더(aic-screens/aic.table/<인스턴스 id>/)에 쓴다.
// manifest 에 workFolder 가 없으므로(table.md 1절) 화면은 폴더 없이 뜨고, 저장하기 전에 이 검사가 기본 폴더를 정한다(사람이 폴더를 정해 둔 것처럼).
// 논리는 src/logic.ts 를 메모리 안에서 묶어 올린다. AI 의 조작과 read_selection 은 코어의 Engine, Generations, WorkFiles 를 직접 부른다.
// 사람의 일은 모두 화면을 누르고 글자를 쳐서 한다. Edge 나 Chrome 이 필요하다(AIC_BROWSER). 화면 사진을 남기려면 AIC_SHOTS 에 폴더를 적는다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { AI_ID, Auth, Engine, HUMAN_ID, makePlugin, openStorage, PluginRunner, Reads, Switches } from '../../core/src/index.ts';
import { startCoreServer } from '../../core/src/host/server.ts';
import { Generations } from '../../core/src/generation/generation.ts';
import { PICK_LABEL } from '../../core/src/concept/concept.ts';
import { WorkFolders } from '../../core/src/files/folder.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { stopPngRenderer } from '../../core/src/render/png.ts';
import { tcCsv } from '../src/chart.js';

process.env.AIC_NO_BROWSER = '1';
const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.AIC_PORT ?? 4561);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-table-core-'));
const shots = process.env.AIC_SHOTS ?? null;

const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find((p) => fs.existsSync(p));
if (!browserPath) { console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다'); process.exit(2); }

// ---- 코어 ----
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(dataDir);
const runner = await PluginRunner.create();
const bundle = await build({ entryPoints: [path.join(pluginDir, 'src/logic.ts')], bundle: true, format: 'iife', target: 'es2022', platform: 'neutral', mainFields: ['module', 'main'], conditions: ['import'], legalComments: 'none', logLevel: 'warning', write: false });
const plugin = makePlugin(JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8')), bundle.outputFiles[0].text, pluginDir);
const plugins = new Map([[plugin.manifest.id, plugin]]);
const storage = await openStorage(`sqlite:${path.join(dataDir, 'aic.sqlite')}`);
const auth = new Auth(storage);
await auth.ensureDefaults();
const humanKey = await auth.issue(HUMAN_ID);
const engine = new Engine(storage, runner, plugins);
engine.workFolders = new WorkFolders(engine, { data: dataDir, computer: 'abcd0123'.repeat(4), settleMs: 150, settleMaxMs: 1200 });
const reads = new Reads(engine);
const generations = new Generations(engine, reads);
const files = new WorkFiles(engine, reads);
const doc = (await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: 'Table check', plugin: 'aic.table' })).documentId;
const ai = { documentId: doc, participant: AI_ID, tool: { name: 'check' } };
let reqNo = 0;
const latest = () => storage.transaction(doc, async (tx) => (await tx.latestRevision()));
async function aiApply(steps, instance) {
  const r = await engine.apply(ai, { requestId: `ai-${(reqNo += 1)}`, base: await latest(), ...(instance ? { instance } : {}), steps });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}
// 사람이 화면에서 한 조작은 아직 공통 history 에 들지 않았을 수 있다. 다른 참여자의 변경까지 얹은 상태를 읽는다
const screen = async (instance = null) => { const r = await reads.readConcept(ai, null, instance, { forScreen: true }); return r.withOthers ?? r.body; };
const readSelection = async () => (await generations.readAnySelection(ai, null)).text;
const currentSelection = () => storage.transaction(doc, (tx) => tx.currentConceptSelection(HUMAN_ID));
const workFileRows = () => storage.transaction(doc, (tx) => tx.workFiles());
const server = await startCoreServer({ engine, auth, plugins, port: PORT, language: 'en' });

// AI 가 만든 첫 표와 차트
const SALES_COLUMNS = [
  { key: 'region', name: 'Region', type: 'text' },
  { key: 'sales', name: 'Sales', type: 'number', unit: 'USD' },
  { key: 'units', name: 'Units', type: 'number' },
];
const SALES_ROWS = [['North', 120, 10], ['South', 90, 8], ['East', 150, 12], ['West, coast', 70, 5]];
await aiApply([
  { op: 'table.add', as: '$s', input: { name: 'Sales by region', columns: SALES_COLUMNS, rows: SALES_ROWS, note: 'Numbers for the check' } },
  { op: 'chart.add', input: { table: '$s', kind: 'bar', x: 'region', y: 'sales', title: 'Sales by region' } },
]);

// ---- 브라우저 ----
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, 'about:blank'], { stdio: 'ignore' });
let list;
for (let i = 0; i < 150; i += 1) { try { list = await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json(); if (list.find((t) => t.type === 'page')) break; } catch {} await sleep(100); }
const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let seq = 0;
const waits = new Map();
const sessions = new Set();
const problems = [];
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const i = (seq += 1);
  const timer = setTimeout(() => { waits.delete(i); reject(new Error(`${method}: no answer in 15s`)); }, 15000);
  waits.set(i, (m) => { clearTimeout(timer); if (m.error) reject(new Error(`${method}: ${m.error.message}`)); else resolve(m.result); });
  ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
});
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) { waits.get(m.id)?.(m); waits.delete(m.id); return; }
  if (m.method === 'Target.attachedToTarget') {
    const s = m.params.sessionId;
    sessions.add(s);
    for (const x of ['Runtime.enable', 'Log.enable', 'Page.enable']) send(x, {}, s).catch(() => {});
    send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false }, s).catch(() => {});
  }
  if (m.method === 'Target.detachedFromTarget') sessions.delete(m.params.sessionId);
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  // 검사의 코어는 사용 통계를 두지 않아(startCoreServer 에 usage 가 없다) AIC 화면이 읽는 /api/usage-stats 가 404 다. 플러그인과 상관없다
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon|\/api\/usage-stats$/.test(m.params.entry.url ?? '')) problems.push(`${m.params.entry.text}${m.params.entry.url ? ` (${m.params.entry.url})` : ''}`);
};
await send('Runtime.enable');
await send('Page.enable');
await send('Log.enable');
await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });

async function waitFor(fn, what, ms = 10000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(120);
  }
  throw new Error(`기다리다 끝남: ${what}${last ? ` (${last.message})` : ''}`);
}
const main = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
/** 맞는 frame 들에서 식을 돌린다. 화면을 옮기는 사이 옛 frame 이 남아 있을 수 있으므로 참인 값을 준 첫 frame 의 값을 쓰고, 없으면 첫 값을 준다. */
async function inFrame(match, expression) {
  const got = [];
  for (const s of [undefined, ...sessions]) {
    let tree;
    try { tree = await send('Page.getFrameTree', {}, s); } catch { continue; }
    const frames = [];
    const walk = (n) => { frames.push(n.frame); for (const c of n.childFrames ?? []) walk(c); };
    walk(tree.frameTree);
    for (const f of frames.filter(match)) {
      try {
        const { executionContextId } = await send('Page.createIsolatedWorld', { frameId: f.id, worldName: 'check' }, s);
        const r = await send('Runtime.evaluate', { expression, contextId: executionContextId, returnByValue: true, awaitPromise: true }, s);
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        if (r.result.value) return r.result.value;
        got.push(r.result.value);
      } catch (e) {
        if (/Cannot find|No frame|not found|no answer/i.test(e.message)) continue;
        throw e;
      }
    }
  }
  if (got.length) return got[0];
  throw new Error('frame 을 찾지 못했다');
}
const frame = (expr) => inFrame((f) => /\/plugin\/aic\.table\/ui\//.test(f.url), expr);
const framePos = () => main(`(() => { const b = document.getElementById('view').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
const mouse = (type, p, modifiers = 0) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, modifiers });
async function clickAt(q, modifiers = 0) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, buttons: 0 }); await mouse('mousePressed', q, modifiers); await mouse('mouseReleased', q, modifiers); await sleep(150); }
// CDP 의 modifiers 값(Alt 1, Ctrl 2, Meta 4, Shift 8)
const CTRL = 2;
const SHIFT = 8;
/** from 에서 눌러 왼쪽 버튼을 누른 채 to 까지 옮긴 뒤 놓는다. */
async function dragAt(from, to, modifiers = 0) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y, buttons: 0, modifiers });
  await mouse('mousePressed', from, modifiers);
  await mouse('mouseMoved', { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }, modifiers);
  await mouse('mouseMoved', to, modifiers);
  await mouse('mouseReleased', to, modifiers);
  await sleep(150);
}
/** 플러그인 화면 안의 요소에서 가로 비율 at, 세로 비율 v 의 곳(창의 위치). */
async function pluginPoint(selectorExpr, what, at = 0.5, v = 0.5) {
  const b = await waitFor(() => frame(`(() => { const b = ${selectorExpr}; if (!b || b.disabled || b.hidden) return null; b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); return r.width > 0 ? { x: r.left + r.width * ${at}, y: r.top + r.height * ${v} } : null; })()`), what);
  const f = await framePos();
  return { x: f.x + b.x, y: f.y + b.y };
}
// 아이콘 버튼은 글자가 없으므로 이름(aria-label)으로도 찾는다
const buttonExpr = (label) => `[...document.querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(label)} || x.getAttribute('aria-label') === ${JSON.stringify(label)})`;
const clickButton = async (label) => clickAt(await pluginPoint(buttonExpr(label), `${label} 버튼`));
const talkText = () => frame(`document.getElementById('talkBar').hidden ? '' : document.getElementById('talkBar').innerText`);
const toastText = () => frame(`document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent`);
const drawnRev = () => main('drawnRev');
const waitDrawn = async (rev) => waitFor(async () => (await drawnRev()) === rev && (await main(`renderedRevs.has(${JSON.stringify(rev)})`)), `화면이 ${rev} 를 그림`, 15000);
// 표와 차트에서 누를 것
const cellQ = (r, c) => `document.querySelector('#tbody tr[data-row="${r}"] td[data-c="${c}"]')`;
const rowQ = (r) => `document.querySelector('#tbody tr[data-row="${r}"] th.rh')`;
const markQ = (si, r) => `document.querySelector('#chartBox svg g.tc-series[data-series="${si}"] [data-row="${r}"]')`;
const legendQ = (si) => `document.querySelector('#chartBox svg g.tc-legend[data-series="${si}"]')`;
/**
 * 표와 차트의 표시. cells 는 "행:열 차례", rows 는 고른 행, marked 는 차트에서 고른 것의 행, marks 는 표시된 막대와 점("계열:행"),
 * series 는 표시된 범례(계열의 차례)다.
 */
const lit = async () => JSON.parse(await frame(`JSON.stringify({
  cells: [...document.querySelectorAll('#tbody td.c.on')].map((td) => td.closest('tr').getAttribute('data-row') + ':' + td.getAttribute('data-c')),
  rows: [...document.querySelectorAll('#tbody tr.on')].map((tr) => tr.getAttribute('data-row')),
  marked: [...document.querySelectorAll('#tbody tr.marked')].map((tr) => tr.getAttribute('data-row')),
  marks: [...document.querySelectorAll('#chartBox svg g.tc-series [data-row].tc-on')].map((n) => n.closest('g.tc-series').getAttribute('data-series') + ':' + n.getAttribute('data-row')),
  series: [...document.querySelectorAll('#chartBox svg g.tc-legend.tc-on')].map((n) => n.getAttribute('data-series')),
})`));
/** 보내는 칸에 part 가 나올 때까지 기다린다. 끝나면 그때의 보내는 칸과 표시를 함께 알린다. */
async function waitTalk(part, what) {
  try {
    return await waitFor(async () => { const x = await talkText(); return x.includes(part) ? x : null; }, what);
  } catch (e) {
    throw new Error(`${e.message}. 보내는 칸: ${JSON.stringify(await talkText())}, 표시: ${JSON.stringify(await lit())}`);
  }
}
/** 고르기만 한 것(아직 보내지 않은 것)을 AI 가 읽은 글이 re 에 맞을 때까지 기다린다. */
const pickRead = (re, what) => waitFor(async () => { const x = await readSelection(); return x.includes(PICK_LABEL) && re.test(x) ? x : null; }, what);
const shot = async (name) => {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  const s = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, name), Buffer.from(s.data, 'base64'));
};
/** 이 화면(인스턴스)의 폴더(작업 폴더 안의 상대 경로 aic-screens/aic.table/<인스턴스 id>). */
const screenDir = async (instance) => {
  const rel = await engine.workFolders.screenFolder(doc, instance);
  assert.match(rel, new RegExp(`^aic-screens/aic\\.table/${instance}$`));
  return rel;
};
/** 저장했다는 알림을 기다려 폴더 안의 상대 경로를 꺼낸다. */
async function savedPath(name, ms = 20000) {
  const re = new RegExp(`^Saved ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} to the work folder: (.+)$`);
  const text = await waitFor(async () => re.test(await toastText()) && (await toastText()), `${name} 을 저장했다는 알림`, ms);
  return re.exec(text)[1];
}
/** PNG 의 색 종류와 왼쪽 위 점 하나(첫 줄의 첫 점은 거르기 방식과 상관없이 값 그대로다). */
function pngCorner(bytes) {
  assert.ok(bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'PNG 의 머리');
  let at = 8;
  let head = null;
  const idat = [];
  while (at < bytes.length) {
    const len = bytes.readUInt32BE(at);
    const type = bytes.toString('latin1', at + 4, at + 8);
    const body = bytes.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') head = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], color: body[9] };
    if (type === 'IDAT') idat.push(body);
    at += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const channels = { 2: 3, 6: 4 }[head.color];
  assert.ok(head.depth === 8 && channels, `8비트 RGB 나 RGBA 다(${JSON.stringify(head)})`);
  return { ...head, corner: [...raw.subarray(1, 1 + channels)] };
}

// 단계의 결과는 끝난 바로 그때도 적는다(도중에 멈춰도 어디까지 왔는지 남게)
const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push(`통과: ${name}`);
  } catch (e) {
    results.push(`실패: ${name}: ${e.message}`);
    process.exitCode = 1;
  }
  console.log(`  [${results.at(-1).slice(0, 2)}] ${name.slice(0, 50)}`);
}

await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });

await step('화면이 뜬다: 작업 폴더 창 없이(workFolder 를 적지 않았다) 목록에 표와 차트가 나오고, 막대 넷과 행 넷이 그려지며, 위쪽 줄은 얇고 아이콘마다 이름이 있다', async () => {
  await waitFor(() => frame(`!document.getElementById('main').hidden && document.querySelectorAll('#tbody tr[data-row]').length === 4`), '표의 행', 20000);
  assert.equal(await main(`document.querySelector('[data-folder-required]') !== null`), false, '작업 폴더 창이 뜨지 않는다');
  await waitDrawn(await latest());
  // AI 가 제목만 주면 목록의 차트 이름도 그 제목이다(0.2.0)
  assert.deepEqual(await frame(`[...document.querySelectorAll('#list .pick')].map((b) => b.textContent)`), ['Sales by region', 'Sales by region']);
  assert.equal(await frame(`document.querySelector('#list h2').textContent`), '1 table');
  const drawn = await frame(`(() => ({ bars: [...document.querySelectorAll('#chartBox svg g.tc-series [data-row]')].map((n) => n.tagName + n.getAttribute('data-row')), title: document.querySelector('#chartBox svg').getAttribute('aria-label'), cells: [...document.querySelectorAll('#tbody tr[data-row="3"] td')].map((td) => td.textContent), head: document.getElementById('tableHead').innerText }))()`);
  assert.deepEqual(drawn.bars, ['rect0', 'rect1', 'rect2', 'rect3'], JSON.stringify(drawn));
  assert.equal(drawn.title, 'Sales by region (ch1), bar chart');
  assert.deepEqual(drawn.cells, ['West, coast', '70', '5']);
  assert.match(drawn.head, /Sales by region\s+tb1\s+4 rows/);
  assert.match(drawn.head, /Note: Numbers for the check/);
  const bar = await frame(`(() => { const b = document.getElementById('bar').getBoundingClientRect(); return { h: Math.round(b.height), icons: [...document.querySelectorAll('#bar button.icon')].filter((x) => !x.hidden).map((x) => ({ label: x.getAttribute('aria-label'), title: x.getAttribute('title'), w: Math.round(x.getBoundingClientRect().width) })) }; })()`);
  assert.ok(bar.h <= 40, `위쪽 줄 높이 ${bar.h}`);
  // 사람의 정렬과 거르기는 0.2.0 에서 없앴다(AI 의 일이다)
  assert.deepEqual(bar.icons.map((x) => x.label), ['Table and chart list', 'Layout', 'Save CSV', 'Save chart', 'How to use']);
  assert.equal(await frame(`document.querySelectorAll('#thead button, #filterBar').length`), 0, '열 머리에 정렬 버튼이 없고 거르는 줄이 없다');
  assert.ok(bar.icons.every((x) => x.title && x.w <= 32), JSON.stringify(bar.icons));
  await shot('table-start.png');
});

await step('셀을 누르면 보내는 칸이 뜨고, 차트의 그 행 막대가 표시되며, AI 가 고르기만 한 것으로 읽는다. 말과 함께 보내면 코어에 선택이 보관되고 AI 가 셀과 값과 말을 읽는다', async () => {
  await clickAt(await pluginPoint(`document.querySelector('#tbody tr[data-row="2"] td[data-c="1"]')`, 'East 의 Sales 칸'));
  await waitFor(async () => (await talkText()).includes('Sales by region, row 2, Sales: 150'), '보내는 칸에 고른 칸');
  assert.deepEqual(await frame(`[...document.querySelectorAll('#chartBox svg [data-row].tc-on')].map((n) => n.getAttribute('data-row'))`), ['2'], '차트에서 그 행의 막대가 표시된다');
  await waitFor(async () => { const t = await readSelection(); return t.includes(PICK_LABEL) && /row 2, sales "Sales": 150/.test(t) ? t : null; }, '고르기만 한 것이 읽힘');
  await clickAt(await pluginPoint(`document.querySelector('#talkBar input[type=text]')`, '할 말 칸'));
  await send('Input.insertText', { text: 'Is this number right?' });
  await clickButton('Send to AI');
  const sel = await waitFor(async () => { const x = await currentSelection(); return x && x.said === 'Is this number right?' ? x : null; }, '코어에 보관된 선택');
  assert.equal(sel.payload.kind, 'aic.table/selection-1');
  assert.equal(sel.payload.table, 'tb1');
  assert.deepEqual(sel.payload.cells, [{ row: 2, column: 'sales' }]);
  assert.deepEqual(sel.records, ['tb1']);
  const text = await readSelection();
  assert.match(text, /Is this number right\?/);
  assert.match(text, /Selected 1 cell:\n- row 2, sales "Sales": 150/);
  await waitFor(async () => /sent \(sel\d+\)/.test(await talkText()), '보낸 표시');
});

await step('차트의 막대를 누르면 그 막대를 고르고 표에서 그 행이 표시되며, 보내면 AI 가 막대의 x 와 y 를 읽는다', async () => {
  await clickAt(await pluginPoint(`document.querySelector('#chartBox svg g.tc-series rect[data-row="0"]')`, 'North 의 막대', 0.5, 0.6));
  await waitFor(async () => (await talkText()).includes('Sales, North: 120 in Sales by region'), '보내는 칸에 고른 막대');
  assert.deepEqual(await frame(`[...document.querySelectorAll('#tbody tr.marked')].map((tr) => tr.getAttribute('data-row'))`), ['0'], '표에서 그 행이 표시된다');
  await clickButton('Send to AI');
  const sel = await waitFor(async () => { const x = await currentSelection(); return x && x.payload.marks ? x : null; }, '막대의 선택');
  assert.deepEqual([sel.payload.chart, sel.payload.marks], ['ch1', [{ series: 'sales', row: 0 }]]);
  assert.deepEqual(sel.records, ['tb1', 'ch1']);
  assert.match(await readSelection(), /x "North", y 120 \(row 0\)/);
  await shot('table-mark.png');
});

// 0.1.0 의 "열 머리의 정렬 아이콘" 단계는 0.2.0 에서 사람의 정렬을 없애며 아래 고르기 단계들로 바꿨다(정렬은 AI 의 rows.sort 다)
await step('셀을 끌면 범위를 고르고(6칸), Ctrl 을 누른 채 끌면 범위를 더하며, 고른 칸을 Ctrl 로 다시 누르면 뺀다. 차트에서 그 행의 막대가 함께 표시되고 AI 가 고른 셀을 읽는다', async () => {
  // 앞 단계의 보내는 칸이 떠 있는 채로 끈다. 끄는 동안 그 칸이 숨거나 바뀌면 표가 움직여 끝 칸이 어긋난다(이 검사가 처음 찾은 문제다)
  assert.equal(await frame(`!document.getElementById('talkBar').hidden`), true, '앞 단계의 보내는 칸이 떠 있다');
  await dragAt(await pluginPoint(cellQ(0, 1), 'North 의 Sales 칸'), await pluginPoint(cellQ(2, 2), 'East 의 Units 칸'));
  await waitTalk('Selected: 6 cells of Sales by region', '보내는 칸에 6칸');
  let s = await lit();
  assert.deepEqual(s.cells, ['0:1', '0:2', '1:1', '1:2', '2:1', '2:2']);
  assert.deepEqual(s.marks, ['0:0', '0:1', '0:2'], '차트에서 그 행의 막대가 표시된다');
  await dragAt(await pluginPoint(cellQ(3, 0), 'West 의 Region 칸'), await pluginPoint(cellQ(3, 2), 'West 의 Units 칸'), CTRL);
  await waitTalk('Selected: 9 cells of Sales by region', 'Ctrl 로 끌어 더한 9칸');
  assert.deepEqual((await lit()).marks, ['0:0', '0:1', '0:2', '0:3']);
  await clickAt(await pluginPoint(cellQ(1, 1), 'South 의 Sales 칸'), CTRL);
  await waitTalk('Selected: 8 cells of Sales by region', 'Ctrl 로 눌러 뺀 8칸');
  s = await lit();
  assert.deepEqual(s.cells, ['0:1', '0:2', '1:2', '2:1', '2:2', '3:0', '3:1', '3:2']);
  const text = await pickRead(/Selected 8 cells:/, '고른 8칸을 읽음');
  assert.match(text, /- row 3, region "Region": "West, coast"/);
  assert.doesNotMatch(text, /- row 1, sales/, 'Ctrl 로 뺀 칸은 없다');
});

await step('두 계열의 막대 차트에서 다른 계열의 막대를 Ctrl 로 눌러 함께 고르면 보내는 칸에 막대 2개가 나오고 표에서 두 행이 표시되며, AI 가 두 막대를 읽는다', async () => {
  await aiApply([{ op: 'chart.add', input: { table: 'tb1', kind: 'bar', x: 'region', y: ['sales', 'units'], title: 'Sales and units' } }]);
  await waitDrawn(await latest());
  await clickAt(await pluginPoint(`document.querySelector('#list .pick[data-chart="ch2"]')`, '목록의 Sales and units'));
  await waitFor(() => frame(`document.querySelector('#chartBox svg')?.getAttribute('aria-label') === 'Sales and units (ch2), bar chart'`), '두 계열의 차트를 엶');
  await clickAt(await pluginPoint(markQ(0, 0), 'Sales 계열의 North 막대', 0.5, 0.6));
  await clickAt(await pluginPoint(markQ(1, 2), 'Units 계열의 East 막대', 0.5, 0.6), CTRL);
  await waitTalk('Selected: 2 bars in Sales and units', '보내는 칸에 막대 2개');
  const s = await lit();
  assert.deepEqual([s.marks, s.marked], [['0:0', '1:2'], ['0', '2']]);
  const text = await pickRead(/- bar of series "Units": x "East", y 12 \(row 2\)/, '두 막대를 읽음');
  assert.match(text, /- bar of series "Sales": x "North", y 120 \(row 0\)\n- bar of series "Units": x "East", y 12 \(row 2\)/);
});

await step('행 번호를 누르고 Shift 를 누른 채 다른 행 번호를 누르면 그 사이의 행을 모두 고르고, 차트에서 그 행의 막대가 계열마다 표시된다', async () => {
  await clickAt(await pluginPoint(rowQ(1), '행 번호 1'));
  await clickAt(await pluginPoint(rowQ(3), '행 번호 3'), SHIFT);
  await waitTalk('Selected: 3 rows of Sales by region', '보내는 칸에 행 3개');
  const s = await lit();
  assert.deepEqual([s.rows, s.cells, s.marks], [['1', '2', '3'], [], ['0:1', '0:2', '0:3', '1:1', '1:2', '1:3']]);
  await pickRead(/Selected 3 rows:\n#,region,sales,units\n1,South,90,8\n2,East,150,12\n3,"West, coast",70,5/, '세 행을 읽음');
});

await step('범례를 누르면 그 계열을 고르고, Ctrl 을 누른 채 다른 범례를 누르면 더하며, 고른 범례를 Ctrl 로 다시 누르면 뺀다. 표에서는 그 계열의 행이 표시된다', async () => {
  await clickAt(await pluginPoint(legendQ(0), 'Sales 의 범례'));
  await waitTalk('Selected: series Sales in Sales and units', '보내는 칸에 계열 하나');
  await clickAt(await pluginPoint(legendQ(1), 'Units 의 범례'), CTRL);
  await waitTalk('Selected: 2 series in Sales and units', '보내는 칸에 계열 둘');
  const s = await lit();
  assert.deepEqual([s.series, s.marked, s.rows], [['0', '1'], ['0', '1', '2', '3'], []]);
  await pickRead(/- series "Sales" \(column sales\): 4 points[^\n]*\n- series "Units" \(column units\): 4 points/, '두 계열을 읽음');
  await clickAt(await pluginPoint(legendQ(0), 'Sales 의 범례'), CTRL);
  await waitTalk('Selected: series Units in Sales and units', 'Ctrl 로 뺀 뒤 계열 하나');
  assert.deepEqual((await lit()).series, ['1']);
});

await step('여러 종류를 함께 골라 말과 함께 보낸다: 셀을 누르고 Ctrl 로 막대와 행 번호를 더하면 보내는 칸에 종류마다의 수가 나오고, 코어에 보관된 선택에 셀, 행, 막대가 함께 있으며, AI 가 말과 모든 부분을 읽는다', async () => {
  await clickAt(await pluginPoint(cellQ(0, 1), 'North 의 Sales 칸'));
  await clickAt(await pluginPoint(markQ(1, 2), 'Units 계열의 East 막대', 0.5, 0.6), CTRL);
  await clickAt(await pluginPoint(rowQ(3), '행 번호 3'), CTRL);
  await waitTalk('Selected: 1 cell, 1 row of Sales by region, 1 bar in Sales and units', '보내는 칸에 세 종류');
  const s = await lit();
  // 셀(Sales 열)은 Sales 계열의 그 행만, 행은 그 행의 모든 막대, 막대는 그 막대를 표시한다
  assert.deepEqual([s.cells, s.rows, s.marks, s.marked], [['0:1'], ['3'], ['0:0', '0:3', '1:2', '1:3'], ['2']]);
  await clickAt(await pluginPoint(`document.querySelector('#talkBar input[type=text]')`, '할 말 칸'));
  await send('Input.insertText', { text: 'Why do these look different?' });
  await clickButton('Send to AI');
  const sel = await waitFor(async () => { const x = await currentSelection(); return x && x.said === 'Why do these look different?' ? x : null; }, '코어에 보관된 여러 종류의 선택');
  assert.deepEqual(sel.payload, { kind: 'aic.table/selection-1', table: 'tb1', chart: 'ch2', cells: [{ row: 0, column: 'sales' }], rows: [3], marks: [{ series: 'units', row: 2 }], labels: { tb1: 'Sales by region', ch2: 'Sales and units' } });
  assert.deepEqual(sel.records, ['tb1', 'ch2']);
  const text = await readSelection();
  assert.match(text, /Why do these look different\?/);
  assert.match(text, /The person selected several things together: 1 cell, 1 row, 1 bar\. Each part is below; read them together\./);
  assert.match(text, /Selected 1 cell:\n- row 0, sales "Sales": 120/);
  assert.match(text, /Selected 1 row:\n#,region,sales,units\n3,"West, coast",70,5/);
  assert.match(text, /- bar of series "Units": x "East", y 12 \(row 2\)/);
  await waitFor(async () => /sent \(sel\d+\)/.test(await talkText()), '보낸 표시');
  await shot('table-mixed.png');
});

await step('화면의 차트는 칸의 크기 그대로 그린다: svg 의 폭이 칸의 안쪽 폭과 같고 축 글자의 높이가 11px 이상이며, 창의 크기를 바꾸면 새 크기로 다시 그린다', async () => {
  const measure = async () => JSON.parse(await frame(`(() => { const box = document.getElementById('chartBox'); const svg = box.querySelector('svg.tc-chart'); if (!svg) return ''; const r = svg.getBoundingClientRect(); const ticks = [...svg.querySelectorAll('g.tc-axis text')].map((n) => n.getBoundingClientRect().height); return JSON.stringify({ boxW: box.clientWidth, boxH: box.clientHeight, w: r.width, h: r.height, viewBox: svg.getAttribute('viewBox'), ticks: ticks.length, low: Math.min(...ticks) }); })()`));
  // 칸의 안쪽(padding 6px 씩을 뺀 것)이 그림의 크기다. 아주 작은 칸은 360x220 으로 그린다
  const fits = (m) => m.viewBox === `0 0 ${Math.max(360, m.boxW - 12)} ${Math.max(220, m.boxH - 12)}`;
  const check = (m, what) => {
    assert.ok(fits(m), `${what}: 그림의 크기가 칸의 안쪽 크기다 ${JSON.stringify(m)}`);
    assert.ok(Math.abs(m.w - (m.boxW - 12)) <= 2, `${what}: svg 의 폭이 칸의 폭에 가깝다 ${JSON.stringify(m)}`);
    assert.ok(m.ticks >= 4 && m.low >= 11, `${what}: 축 글자의 높이가 11px 이상이다 ${JSON.stringify(m)}`);
  };
  const wide = await measure();
  check(wide, '1500x1000 창');
  await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 760, deviceScaleFactor: 1, mobile: false });
  const narrow = await waitFor(async () => { const m = await measure(); return m.boxW !== wide.boxW && fits(m) ? m : null; }, '창을 줄인 뒤 다시 그림');
  check(narrow, '1100x760 창');
  await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
  await waitFor(async () => { const m = await measure(); return m.boxW === wide.boxW && fits(m) ? m : null; }, '창을 되돌린 뒤 다시 그림');
  console.log(`  차트 칸 ${wide.boxW}x${wide.boxH} 에 그림 ${wide.viewBox}(svg 폭 ${wide.w}), 줄인 창의 칸 ${narrow.boxW}x${narrow.boxH} 에 ${narrow.viewBox}, 축 글자 높이의 가장 작은 값 ${wide.low.toFixed(1)}px 과 ${narrow.low.toFixed(1)}px`);
});

await step('나누는 선: 차트와 표 사이의 선을 끌면 차트가 그만큼 커지고 표가 줄며 차트를 새 높이로 다시 그리고, 멀리 끌어도 표는 120px 을 남기며, 두 번 누르면 처음 나눔으로 돌아간다', async () => {
  const sizes = async () => JSON.parse(await frame(`JSON.stringify({ chart: document.getElementById('chartBox').getBoundingClientRect().height, table: document.getElementById('tableBox').getBoundingClientRect().height, split: document.getElementById('split').getBoundingClientRect().height, hidden: document.getElementById('split').hidden, viewBox: document.querySelector('#chartBox svg.tc-chart')?.getAttribute('viewBox') ?? '' })`));
  const before = await sizes();
  assert.equal(before.hidden, false, '차트와 표를 함께 보면 선이 보인다');
  assert.equal(Math.round(before.split), 8);
  const from = await pluginPoint(`document.getElementById('split')`, '나누는 선');
  await dragAt(from, { x: from.x, y: from.y + 80 });
  const moved = await waitFor(async () => { const m = await sizes(); return Math.abs(m.chart - (before.chart + 80)) <= 2 && Math.abs(Number(m.viewBox.split(' ')[3]) - Math.max(220, m.chart - 2 - 12)) <= 2 ? m : null; }, '끈 만큼 커진 차트를 다시 그림');
  assert.ok(Math.abs(moved.table - (before.table - 80)) <= 2, `표가 그만큼 줄었다 ${JSON.stringify({ before, moved })}`);
  // 창(1500x1000) 밖의 곳은 브라우저가 받지 않으므로 창의 아래 끝 가까이로 끈다
  await dragAt(await pluginPoint(`document.getElementById('split')`, '나누는 선'), { x: from.x, y: 995 });
  let last = null;
  const far = await waitFor(async () => { last = await sizes(); return last.table <= 121 ? last : null; }, '표가 가장 작아짐').catch((e) => { throw new Error(`${e.message} ${JSON.stringify(last)}`); });
  assert.ok(far.table >= 119, `표는 120px 을 남긴다 ${JSON.stringify(far)}`);
  const at = await pluginPoint(`document.getElementById('split')`, '나누는 선');
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', buttons: 1, clickCount: 2 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', buttons: 0, clickCount: 2 });
  await waitFor(async () => { const m = await sizes(); return Math.abs(m.chart - before.chart) <= 1 ? m : null; }, '두 번 눌러 처음 나눔');
  console.log(`  차트 ${before.chart} 에서 끈 뒤 ${moved.chart}(표 ${before.table} 에서 ${moved.table}), 멀리 끈 뒤 표 ${far.table}`);
});

let csvFile = null;
await step('[Save CSV]: 화면이 만든 CSV(UTF-8, BOM, CRLF)가 작업의 파일로 올라가 csv.set 으로 표에 달리고, downloadFile 이 이 화면의 폴더(aic-screens/aic.table/p1/)에 쓴 파일이 표의 행과 같다. 다시 누르면 새 파일을 만들지 않는다', async () => {
  // 사람이 작업 폴더를 정해 둔 것처럼 기본 폴더를 만든다(폴더가 없으면 호스트가 폴더를 정하는 창을 먼저 띄운다)
  const folder = await engine.workFolders.ensure(doc);
  const files0 = (await workFileRows()).length;
  await clickButton('Save CSV');
  const rel = await savedPath('Sales by region.csv');
  assert.equal(rel, `${await screenDir('p1')}/Sales by region.csv`);
  const full = path.join(folder, ...rel.split('/'));
  const bytes = fs.readFileSync(full);
  const want = Buffer.from(tcCsv(SALES_COLUMNS, SALES_ROWS), 'utf8');
  assert.ok(bytes.equals(want), `파일이 표의 행과 같다:\n${bytes.toString('utf8')}`);
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'UTF-8 BOM');
  const text = bytes.toString('utf8').slice(1);
  assert.equal(text, 'Region,Sales,Units\r\nNorth,120,10\r\nSouth,90,8\r\nEast,150,12\r\n"West, coast",70,5\r\n');
  const s = await waitFor(async () => { const tb = (await screen()).tables[0]; return tb.csv ? tb : null; }, 'csv.set 저장');
  csvFile = s.csv.file;
  assert.equal(s.csv.digest, s.digest, '지금 표의 CSV 다');
  const rows = await workFileRows();
  assert.equal(rows.length, files0 + 1);
  const row = rows.find((r) => r.id === csvFile);
  assert.deepEqual([row.fileName, row.location], ['Sales by region.csv', 'db']);
  // AI 가 빈 조작으로 사람의 변경을 합친 뒤 읽는 글
  await aiApply([]);
  assert.match((await reads.readConcept(ai, null)).text, new RegExp(`CSV file saved by the person: ${csvFile} "Sales by region\\.csv", up to date with the table\\.`));
  await waitDrawn(await latest());
  // 다시 누르면 같은 파일을 다시 둔다(같은 이름과 같은 바이트라 다시 쓰지 않는다)
  await frame(`document.getElementById('toast').hidden = true`);
  await clickButton('Save CSV');
  assert.equal(await savedPath('Sales by region.csv'), rel);
  assert.equal((await workFileRows()).length, files0 + 1, '새 파일을 만들지 않는다');
  assert.deepEqual(fs.readdirSync(path.join(folder, ...(await screenDir('p1')).split('/'))), ['Sales by region.csv']);
  console.log(`  CSV ${csvFile}: ${rel} ${bytes.length} 바이트`);
});

let big = null;
await step('큰 데이터: AI 가 10MB 넘는 CSV 를 이 화면의 폴더에 쓰고 add_file 로 넣은 뒤 1,000행마다 하나를 표에 넣고 source.set 을 보내면, 표 위와 차트 아래에 보이는 부분의 줄이 나오고 [Save CSV] 가 그 파일의 경로를 알린다(복사하지 않는다)', async () => {
  const folder = await engine.workFolders.ensure(doc);
  const dir = path.join(folder, ...(await screenDir('p1')).split('/'));
  fs.mkdirSync(dir, { recursive: true });
  const total = 400000;
  const lines = ['id,path,ms'];
  const picked = [];
  for (let i = 0; i < total; i += 1) {
    const row = [i, `/api/items/${i % 97}/details`, (i * 7919) % 997];
    lines.push(row.join(','));
    if (i % 1000 === 0) picked.push(row);
  }
  const csvPath = path.join(dir, 'requests.csv');
  fs.writeFileSync(csvPath, `${lines.join('\n')}\n`);
  const size = fs.statSync(csvPath).size;
  assert.ok(size > engine.fileLimits.largeBytes, `10MB 를 넘는다(${size} 바이트)`);
  const added = await files.addLocal(ai, csvPath, 'requests.csv');
  engine.onNotice(doc, 'file', added.file.id); // MCP 의 add_file 처럼 사람의 화면에 알린다
  assert.equal(added.file.location, 'folder', '그 자리의 파일이다');
  assert.equal(added.file.path, `${await screenDir('p1')}/requests.csv`);
  assert.ok(added.file.full_path, 'add_file 의 답에 full_path');
  const r = await aiApply([
    { op: 'table.add', as: '$r', input: { name: 'Requests', columns: [{ key: 'id', type: 'number' }, { key: 'path' }, { key: 'ms', type: 'number', unit: 'ms' }], rows: picked } },
    { op: 'source.set', input: { table: '$r', file: added.file.id, rows: total, shown: 'every 1,000th row' } },
    { op: 'chart.add', input: { table: '$r', kind: 'line', x: 'id', y: 'ms', title: 'Time per request' } },
  ]);
  assert.match(r.summary, new RegExp(`now shows 400 of 400,000 rows of ${added.file.id} \\("requests\\.csv"`));
  big = { file: added.file.id, path: added.file.path, size };
  await waitDrawn(await latest());
  await waitFor(() => frame(`document.querySelectorAll('#list .pick').length === 5`), '목록의 새 표와 차트');
  assert.equal(await frame(`[...document.querySelectorAll('#list .len')].map((n) => n.textContent).join('|')`), '4 rows|400 of 400,000 rows');
  await clickAt(await pluginPoint(`document.querySelector('#list .pick[data-table="tb2"]')`, '목록의 Requests'));
  const shown = await waitFor(() => frame(`document.querySelector('#tableHead .shown')?.textContent ?? ''`), '보이는 부분의 줄');
  assert.equal(shown, `Showing 400 of 400,000 rows: every 1,000th row Whole data: requests.csv (${added.file.id})`);
  await waitFor(() => frame(`(document.querySelector('#chartBox svg')?.textContent ?? '').includes('Showing 400 of 400,000 rows: every 1,000th row')`), '차트 아래의 같은 줄');
  assert.equal(await frame(`document.querySelectorAll('#tbody tr[data-row]').length < 100`), true, '보이는 행만 그린다');
  assert.match(await frame(`document.querySelector('#bar button[aria-label="Save CSV"]').getAttribute('title')`), /saves the whole data file requests\.csv into this screen's folder/);
  await frame(`document.getElementById('toast').hidden = true`);
  await clickButton('Save CSV');
  const rel = await savedPath('requests.csv');
  assert.equal(rel, added.file.path, '이미 작업 폴더에 있는 파일은 그 경로를 알린다');
  assert.equal(fs.statSync(csvPath).size, size);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['Sales by region.csv', 'requests.csv'], '복사본을 만들지 않는다');
  await shot('table-big.png');
  console.log(`  큰 CSV ${added.file.id}: ${rel} ${size} 바이트`);
});

await step('[Save chart]: 열어 둔 차트를 SVG 로, 투명 바탕의 PNG 로 이 화면의 폴더에 저장한다', async () => {
  const folder = await engine.workFolders.ensure(doc);
  await clickAt(await pluginPoint(`document.querySelector('#list .pick[data-chart="ch1"]')`, '목록의 Sales by region 차트'));
  await waitFor(() => frame(`document.querySelector('#chartBox svg')?.getAttribute('aria-label') === 'Sales by region (ch1), bar chart'`), '첫 차트를 엶');
  await frame(`document.getElementById('toast').hidden = true`);
  await clickButton('Save chart');
  await clickButton('Save as SVG');
  const svgText = await waitFor(async () => /^Saved .+\.svg to the work folder: .+\.svg$/.test(await toastText()) && (await toastText()), 'SVG 를 저장했다는 알림', 20000);
  const svgRel = svgText.replace(/^Saved .+ to the work folder: /, '');
  assert.ok(svgRel.startsWith(`${await screenDir('p1')}/`), svgRel);
  const svg = fs.readFileSync(path.join(folder, ...svgRel.split('/')), 'utf8');
  assert.match(svg, /^(<\?xml[^>]*>\s*)?<svg[\s>]/);
  assert.ok(svg.includes('Sales by region') && svg.includes('West, coast'), 'SVG 에 제목과 이름이 있다');
  // 화면은 칸의 크기로 그리지만 저장하는 그림은 0.1.0 과 같은 크기다
  assert.match(svg, /<svg[^>]* viewBox="0 0 800 480"[^>]* width="800" height="480"/, '저장한 SVG 는 800x480 이다');
  // PNG: 흰 바탕과 투명 바탕
  await frame(`document.getElementById('toast').hidden = true`);
  await clickButton('Save chart');
  await clickButton('Save as PNG');
  const pngText = await waitFor(async () => /^Saved .+\.png to the work folder: .+\.png$/.test(await toastText()) && (await toastText()), 'PNG 를 저장했다는 알림', 30000);
  const white = pngCorner(fs.readFileSync(path.join(folder, ...pngText.replace(/^Saved .+ to the work folder: /, '').split('/'))));
  await frame(`document.getElementById('toast').hidden = true`);
  await clickButton('Save chart');
  await clickAt(await pluginPoint(`document.querySelector('input[aria-label="Transparent background"]')`, '투명 바탕'));
  assert.equal(await frame(`document.querySelector('input[aria-label="Transparent background"]').checked`), true);
  await clickButton('Save as PNG');
  const clearText = await waitFor(async () => { const x = await toastText(); return /^Saved .+\.png to the work folder: .+\.png$/.test(x) && x !== pngText ? x : null; }, '투명 PNG 를 저장했다는 알림', 30000);
  const clearRel = clearText.replace(/^Saved .+ to the work folder: /, '');
  const clear = pngCorner(fs.readFileSync(path.join(folder, ...clearRel.split('/'))));
  assert.deepEqual([white.width, white.height, clear.width, clear.height], [800, 480, 800, 480], 'PNG 도 800x480 이다');
  assert.equal(white.corner.slice(0, 3).join(','), '255,255,255', `흰 바탕의 왼쪽 위 ${JSON.stringify(white)}`);
  assert.ok(clear.color === 6 && clear.corner[3] === 0, `투명 바탕의 왼쪽 위 ${JSON.stringify(clear)}`);
  console.log(`  SVG ${svgRel} ${svg.length} 글자, PNG ${white.width}x${white.height} (색 종류 ${white.color}), 투명 PNG ${clearRel} (색 종류 ${clear.color})`);
});

await step('여덟 가지 차트: AI 가 표 하나로 막대, 가로 막대, 선, 영역, 원, 도넛, 산점도, 거품 차트를 더하면 화면이 모두 그리고(글자 높이 11px 이상), 하나씩 누르면 보내는 칸에 나오며, 브라우저 오류가 없다', async () => {
  const before = problems.length;
  const kinds = [
    { kind: 'bar', x: 'region', y: 'sales' },
    { kind: 'hbar', x: 'region', y: 'sales' },
    { kind: 'line', x: 'region', y: ['sales', 'units'] },
    { kind: 'area', x: 'region', y: ['sales', 'units'], stacked: true },
    { kind: 'pie', x: 'region', y: 'sales' },
    { kind: 'donut', x: 'region', y: 'units' },
    { kind: 'scatter', x: 'sales', y: 'units' },
    { kind: 'bubble', x: 'sales', y: 'units', size: 'units' },
  ];
  await aiApply(kinds.map((k) => ({ op: 'chart.add', input: { table: 'tb1', ...k, title: `Every kind: ${k.kind}` } })));
  await waitDrawn(await latest());
  const charts = (await screen()).charts.filter((c) => c.name.startsWith('Every kind: '));
  assert.deepEqual(charts.map((c) => c.kind), kinds.map((k) => k.kind));
  const seen = [];
  for (const c of charts) {
    await clickAt(await pluginPoint(`document.querySelector('#list .pick[data-chart="${c.id}"]')`, `목록의 ${c.name}`));
    const got = JSON.parse(await waitFor(() => frame(`(() => { const svg = document.querySelector('#chartBox svg.tc-chart'); if (!svg || !svg.getAttribute('aria-label').startsWith(${JSON.stringify(`${c.name} (${c.id}), `)})) return ''; const texts = [...svg.querySelectorAll('text')]; return JSON.stringify({ marks: svg.querySelectorAll('g.tc-series [data-row]').length, cannot: texts.some((n) => /^(Cannot draw|No values)/.test(n.textContent)), low: Math.min(...texts.map((n) => n.getBoundingClientRect().height).filter((h) => h > 0)) }); })()`), `${c.kind} 차트를 엶`));
    assert.ok(got.marks >= 4 && !got.cannot, `${c.kind}: ${JSON.stringify(got)}`);
    assert.ok(got.low >= 11, `${c.kind}: 글자 높이 ${JSON.stringify(got)}`);
    // 원과 도넛은 조각의 가운데가 조각 밖일 수 있어 범례를 누른다(범례는 그 조각이다)
    const target = c.kind === 'pie' || c.kind === 'donut' ? `document.querySelector('#chartBox svg g.tc-legend[data-row="2"]')` : markQ(0, 2);
    await clickAt(await pluginPoint(target, `${c.kind} 의 행 2`));
    const talk = await waitFor(async () => { const x = await talkText(); return x.includes(` in Every kind: ${c.kind}`) ? x : null; }, `${c.kind} 를 고른 보내는 칸`);
    seen.push(`${c.kind} ${got.marks}개(${talk.split('\n')[0].replace(/^Selected:\s*/, '')})`);
  }
  assert.equal(problems.length, before, `브라우저 오류: ${problems.slice(before).join('\n')}`);
  console.log(`  ${seen.join(', ')}`);
});

await step('다른 화면의 파일(rawdev 2026-12-04): AI 가 두 번째 표 화면(p2)을 더해 옮기고 그 표의 source.set 으로 p1 이 만든 CSV 의 파일 id 를 가리키면, p2 의 [Save CSV] 가 그 파일을 p2 의 폴더에 원본 그대로 쓴다', async () => {
  assert.ok(csvFile, '앞 단계의 CSV 파일');
  const folder = await engine.workFolders.ensure(doc);
  const added = await engine.addInstance(ai, { requestId: `ai-${(reqNo += 1)}`, base: await latest(), package: 'aic.table', title: 'Top region' });
  assert.equal(added.ok && added.instance, 'p2', JSON.stringify(added));
  // 편집 중인 화면이어야 조작을 받으므로 먼저 옮긴다(AI 가 제안하고 사람이 받아들인다)
  const sw = new Switches(engine);
  const human = { documentId: doc, participant: HUMAN_ID, tool: { name: 'check' } };
  const p = await sw.propose(ai, { requestId: `ai-${(reqNo += 1)}`, base: await latest(), to: 'p2' });
  assert.equal(p.ok, true, JSON.stringify(p));
  const moved = await sw.act(human, { requestId: `h-${(reqNo += 1)}`, base: await latest(), proposal: p.proposal.id, action: 'agree' });
  assert.equal(moved.ok && moved.switched, true, JSON.stringify(moved));
  await aiApply([
    { op: 'table.add', as: '$t', input: { name: 'Top region', columns: ['region', { name: 'sales', type: 'number' }], rows: [['East', 150]] } },
    { op: 'source.set', input: { table: '$t', file: csvFile, rows: 4, shown: 'the region with the highest sales' } },
  ], 'p2');
  await waitFor(() => frame(`document.querySelector('#list .pick')?.textContent === 'Top region' && !!document.querySelector('#tableHead .shown')`), 'p2 의 화면', 20000);
  await frame(`document.getElementById('toast').hidden = true`);
  await clickButton('Save CSV');
  const rel = await savedPath('Top region.csv');
  assert.equal(rel, `${await screenDir('p2')}/Top region.csv`);
  const want = fs.readFileSync(path.join(folder, ...(await screenDir('p1')).split('/'), 'Sales by region.csv'));
  assert.ok(fs.readFileSync(path.join(folder, ...rel.split('/'))).equals(want), 'p1 이 만든 CSV 와 같은 바이트다');
  console.log(`  p2 의 저장 ${rel}`);
});

await step('사람이 AIC 화면의 언어를 한국어로 바꾸면 다시 연 플러그인 화면의 글이 한국어다', async () => {
  const res = await fetch(`${server.url}/api/settings/language`, { method: 'POST', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ language: 'ko' }) });
  assert.equal(res.status, 200);
  const ko = () => frame(`document.documentElement.lang === 'ko' && !document.getElementById('main').hidden && document.querySelectorAll('#tbody tr[data-row]').length > 0`);
  try { await waitFor(ko, '한국어 화면', 8000); } catch { await send('Page.reload', { ignoreCache: true }); await waitFor(ko, '다시 연 한국어 화면', 15000); }
  assert.deepEqual(await frame(`[...document.querySelectorAll('#bar button.icon')].filter((x) => !x.hidden).map((b) => b.getAttribute('aria-label'))`), ['표와 차트 목록', '보는 방법', 'CSV 저장', '차트 저장', '쓰는 법']);
  assert.equal(await frame(`document.querySelector('#list h2').textContent`), '표 1개');
  await shot('table-ko.png');
});

for (const r of results) console.log(r);
if (problems.length) { console.log(`브라우저 오류 ${problems.length}개:\n${problems.join('\n')}`); process.exitCode = 1; }
// Windows 에서 kill 만으로는 브라우저가 남아 다음 실행이 같은 포트의 옛 브라우저에 붙는다. 먼저 브라우저에게 끄라고 한다
await Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]);
ws.close();
browser.kill();
await server.close();
await storage.close();
stopPngRenderer();
await sleep(300);
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch {}
process.exit(process.exitCode ?? 0);
