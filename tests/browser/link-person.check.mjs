// 실제 호스트 화면과 실제 코어로 사람이 고르는 연결 설정을 돌려 본다(032 32절). npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/link-person.check.mjs
// 시험용 외부 연결 서버(tests/fixtures/link-server.ts)는 같은 프로세스 안에서 메모리 안 연결로 붙고, 설명의 options 에 사람이 고르는 칸
// project 를 밝힌다. 사람이 외부 연결 기본 화면의 목록 상자에서 고르면 AI 의 보내기에 그 값이 들어가는지, 제조사 목록에서 빠지면 화면이
// 다시 골라야 한다고 알리는지 본다. Edge 나 Chrome 이 필요하다. 다른 곳에 있으면 AIC_BROWSER 에 경로를 적는다. AIC_SHOTS 에 폴더를 적으면
// 화면 사진을 남긴다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AI_ID, Auth, Engine, fixedConnections, Generations, HUMAN_ID, Links, openStorage, PluginRunner, Reads, Switches } from '../../packages/core/src/index.ts';
import { startCoreServer } from '../../packages/core/src/host/server.ts';
import { LinkTestServer } from '../fixtures/link-server.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.AIC_PORT ?? 4441);
const DEBUG = PORT + 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-link-person-'));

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

// ---- 코어와 시험용 외부 연결 서버 ----
const OPTIONS = {
  type: 'object',
  properties: {
    project: {
      type: 'string',
      enum: ['p-3f9a1c', 'p-77b02e'],
      'x-aic-chosenBy': 'person',
      'x-aic-labels': { 'p-3f9a1c': 'AiCommunicator', 'p-77b02e': '<img src=x onerror=alert(1)>스크래치' },
      description: 'Where saves go. Unset means the account Main project.',
    },
    summary: { type: 'string', maxLength: 300 },
  },
};
const tool = new LinkTestServer({ support: { update: true, observe: true, conditionalUpdate: true }, description: { options: OPTIONS } });
const runner = await PluginRunner.create();
const story = runner.load(path.join(root, 'packages/plugin-story'));
const plugins = new Map([[story.manifest.id, story]]);
const storage = await openStorage('sqlite::memory:');
const auth = new Auth(storage);
await auth.ensureDefaults();
const humanKey = await auth.issue(HUMAN_ID);
const engine = new Engine(storage, runner, plugins);
engine.connections = fixedConnections({ vendor: { transport: 'http', url: 'http://vendor.test/mcp', title: '기록 도구' } });
const links = new Links(engine, { transports: () => tool.connect() });
const reads = new Reads(engine);
const gens = new Generations(engine, reads);
const sw = new Switches(engine);
const made = await engine.createDocument({ participant: AI_ID }, { title: '연결 설정 확인', plugin: 'aic.story' });
const doc = made.documentId;
const ai = { documentId: doc, participant: AI_ID, tool: { name: 'check' } };
const human = { documentId: doc, participant: HUMAN_ID };
const latest = () => storage.transaction(doc, async (t) => (await t.latestRevision()));
const rows = await engine.apply(ai, { requestId: 'rows', base: made.revision, steps: [{ op: 'row.add', as: '$s1', input: { list: 'scene', lines: ['장면 1'] } }] });
assert.equal(rows.ok, true, JSON.stringify(rows));
const g = await gens.begin(ai, { requestId: 'gen', base: rows.revision, scope: null, medium: 'text' });
assert.equal(g.ok, true, JSON.stringify(g));
const fin = await gens.finish(ai, { generation: g.generation, body: `<<${rows.ids.$s1}>>\n영희가 온다` });
assert.equal(fin.ok, true, JSON.stringify(fin));
const added = await engine.addInstance(ai, { requestId: 'add', base: await latest(), connection: 'vendor' });
assert.equal(added.ok, true, JSON.stringify(added));
const link = added.instance;
const proposed = await sw.propose(ai, { requestId: 'move', base: await latest(), to: link });
assert.equal(proposed.ok, true, JSON.stringify(proposed));
const agreed = await sw.act(human, { requestId: 'agree', base: await latest(), proposal: proposed.proposal.id, action: 'agree' });
assert.ok(agreed.ok && agreed.switched, JSON.stringify(agreed));
const firstRead = await links.readLink(ai, { refresh: true });
assert.equal(firstRead.ok, true, JSON.stringify(firstRead));
const server = await startCoreServer({ engine, auth, plugins, port: PORT, links });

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
  if (m.method === 'Page.javascriptDialogOpening') problems.push(`대화 상자가 열렸다: ${m.params.message}`);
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
async function until(check, what, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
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
/** AIC_SHOTS 폴더가 있으면 화면 사진을 남긴다. */
const shot = async (name) => {
  if (!process.env.AIC_SHOTS) return;
  fs.mkdirSync(process.env.AIC_SHOTS, { recursive: true });
  await evaluate(`document.querySelector('#linkView [data-person-options]')?.scrollIntoView({ block: 'center' }), true`);
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(process.env.AIC_SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
};
const SELECT = `document.querySelector('#linkView [data-person-select="project"]')`;
const pick = (value) => evaluate(`(() => { const s = ${SELECT}; s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change')); return true; })()`);
const chosenNow = async () => (await links.readLink(ai)).personOptions[0].chosen;

try {
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${server.url}/#key=${humanKey}` });

  await step('외부 연결 기본 화면에 사람이 고르는 칸의 목록 상자가 있고 첫 항목은 "고르지 않음" 이다. 이름은 글자로만 보인다', async () => {
    await waitFor(`!!${SELECT}`, '목록 상자');
    const options = await evaluate(`[...${SELECT}.options].map((o) => [o.value, o.textContent, o.selected])`);
    assert.deepEqual(options, [
      ['', '고르지 않음', true],
      ['p-3f9a1c', 'AiCommunicator (p-3f9a1c)', false],
      ['p-77b02e', '<img src=x onerror=alert(1)>스크래치 (p-77b02e)', false],
    ]);
    assert.equal(await evaluate(`document.querySelectorAll('#linkView img').length`), 0, '이름의 태그가 화면의 요소가 되지 않는다');
    assert.match(await evaluate(`document.querySelector('#linkView [data-person-options]').textContent`), /Where saves go\. Unset means the account Main project\./);
    await shot('01-고르는-칸');
  });

  await step('사람이 고르면 코어에 남고 화면이 다시 그려도 고른 값이다. AI 의 보내기에 그 값이 들어간다', async () => {
    await pick('p-77b02e');
    await until(async () => (await chosenNow()) === 'p-77b02e', '코어에 남음');
    await waitFor(`${SELECT}.value === 'p-77b02e'`, '고른 값');
    const changes = (await reads.readChanges(ai)).text;
    assert.match(changes, new RegExp(`연결 설정 바꿈: ${link} 의 project 를 고르지 않음 에서 p-77b02e 으로\\(사람이 고름\\)`));
    const sent = await links.send(ai, { requestId: 'send-1', artifact: fin.artifact, options: { summary: '확인' } });
    assert.equal(sent.ok, true, JSON.stringify(sent));
    assert.deepEqual(tool.callsOf('aic_send').at(-1).args.options, { summary: '확인', project: 'p-77b02e' });
  });

  await step('제조사 목록에서 고른 값이 빠지면 화면이 다시 골라야 한다고 알리고, AI 의 보내기는 person_option_stale 로 막힌다', async () => {
    tool.options.description = { options: { ...OPTIONS, properties: { ...OPTIONS.properties, project: { ...OPTIONS.properties.project, enum: ['p-3f9a1c'] } } } };
    const r = await links.readLink(ai, { refresh: true });
    assert.equal(r.personOptions[0].stale, true);
    await waitFor(`!!document.querySelector('#linkView [data-person-stale]')`, '다시 골라야 한다는 알림');
    const shown = await evaluate(`(() => { const o = ${SELECT}.selectedOptions[0]; return [o.value, o.textContent, o.disabled]; })()`);
    assert.deepEqual(shown, ['p-77b02e', 'p-77b02e (도구의 목록에 없음)', true]);
    await shot('02-목록에-없는-값');
    const refused = await links.send(ai, { requestId: 'send-2', artifact: fin.artifact });
    assert.deepEqual([refused.ok, refused.error, refused.reason], [false, 'INVALID_STATE', 'person_option_stale']);
  });

  await step('"고르지 않음" 을 고르면 칸을 지우고 다음 보내기에 그 칸이 없다', async () => {
    await pick('');
    await until(async () => (await chosenNow()) === null, '고르지 않음');
    await waitFor(`${SELECT}.value === '' && !document.querySelector('#linkView [data-person-stale]')`, '알림이 사라짐');
    const sent = await links.send(ai, { requestId: 'send-3', artifact: fin.artifact });
    assert.equal(sent.ok, true, JSON.stringify(sent));
    assert.equal('options' in tool.callsOf('aic_send').at(-1).args, false);
  });

  assert.deepEqual(problems, [], `브라우저 오류: ${problems.join(' / ')}`);
  console.log(`모두 통과(${results.length}단계)`);
} finally {
  ws.close();
  browser.kill();
  await server.close();
  await links.close();
  await storage.close();
  await sleep(300);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
