// MySQL 과 SQL Server 저장소의 로그인과 데이터베이스 고르기(032 45.2절, 45.4절 3번)를 실제 브라우저로 본다. npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/storage-login.check.mts
// 서버는 AIC_TEST_MYSQL_DSN, AIC_TEST_MSSQL_DSN 의 것(개발 컴퓨터에서는 Docker 의 mysql:8.4 와 mssql/server:2022)이고, 이 점검만의 aic_test_<무작위>
// 데이터베이스를 만들고 끝나면 지운다. 변수가 없는 서버는 건너뛰고, 둘 다 없으면 아무것도 하지 않는다. 임시 data 폴더와 4320 이 아닌 포트
// (AIC_PORT, 기본 4401, 브라우저 조종은 그다음 번호)로 코어를 켜고(AIC_NO_BROWSER=1), 전체 설정의 [+ 데이터베이스] 에서 로그인, 목록 고르기,
// 더하기, 접속 시험, 로그인 바꾸기를 하고, 처음 화면에서 그 저장소에 새 작업을 만든다. 비밀번호는 출력에 쓰지 않는다. Edge 나 Chrome 이 필요하다.
import '../test-env.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MSSQL_DSN, MYSQL_DSN, mssqlDatabase, mysqlDatabase, type TestSchema } from '../storage/server-dbs.ts';
import { hideDsnSecrets, targetOfDsn } from '../../packages/core/src/store/server-db.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.AIC_PORT ?? 4401);
if (PORT === 4320) throw new Error('4320 은 실행 중인 코어의 포트다. 다른 포트를 쓴다');
const DEBUG = PORT + 1;
const U = `http://127.0.0.1:${PORT}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const servers = [
  { kind: 'mysql', title: 'MySQL', dsn: MYSQL_DSN, fresh: mysqlDatabase, storage: '회사 MySQL', prefix: 'my1' },
  { kind: 'mssql', title: 'SQL Server', dsn: MSSQL_DSN, fresh: mssqlDatabase, storage: '회사 SQL Server', prefix: 'ms1' },
].filter((s) => s.dsn);
if (servers.length === 0) {
  console.log('AIC_TEST_MYSQL_DSN 과 AIC_TEST_MSSQL_DSN 이 없어 건너뛴다');
  process.exit(0);
}

const BROWSERS = [
  process.env.AIC_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter((p): p is string => Boolean(p));
const browserPath = BROWSERS.find((p) => fs.existsSync(p));
if (!browserPath) {
  console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다');
  process.exit(2);
}

/** 출력에 비밀번호와 접속 주소가 섞이지 않게 지운다. */
const secretsOut = servers.flatMap((s) => [s.dsn, targetOfDsn(s.dsn).password]);
const safe = (text: string) => secretsOut.reduce((t, s) => (s ? t.split(s).join('***') : t), servers.reduce((t, s) => hideDsnSecrets(t, s.dsn), text));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-login-check-'));
const data = path.join(tmp, 'data');
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(shots, { recursive: true });
const places: TestSchema[] = [];
for (const s of servers) places.push(await s.fresh());

const core = spawn(process.execPath, ['--import', 'tsx', 'packages/cli/src/aic.ts', 'start', '--port', String(PORT), '--data', data], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, AIC_NO_BROWSER: '1', AIC_LANG: process.env.AIC_CHECK_LANG ?? 'ko' },
});
let coreOut = '';
core.stdout.on('data', (c) => (coreOut += c));
core.stderr.on('data', (c) => (coreOut += c));
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, '--window-size=1300,900', 'about:blank'], { stdio: 'ignore' });

let exitCode = 0;
const results: string[] = [];
let ws: WebSocket | null = null;
let id = 0;
const waiting = new Map<number, (m: { error?: { message: string }; result?: unknown }) => void>();
const problems: string[] = [];

function send(method: string, params: Record<string, unknown> = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    const i = ++id;
    waiting.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws!.send(JSON.stringify({ id: i, method, params }));
  });
}

async function finish() {
  if (ws) await Promise.race([send('Browser.close').catch(() => undefined), sleep(1500)]);
  browser.kill();
  core.kill();
  for (const p of places) await p.drop().catch((e) => console.log(`데이터베이스를 지우지 못했다: ${safe(String(e?.message ?? e))}`));
  setTimeout(() => {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      // 브라우저가 파일을 놓기 전이면 임시 폴더는 남는다
    }
    process.exit(exitCode);
  }, 500);
}

async function waitFor<T>(fn: () => Promise<T>, what: string, ms = 10000): Promise<T> {
  const end = Date.now() + ms;
  let last: Error | undefined;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e as Error;
    }
    await sleep(80);
  }
  throw new Error(`기다리다 끝남: ${what}${last ? ` (${last.message})` : ''}`);
}

async function hostEval(expression: string): Promise<any> {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function hostClick(selector: string) {
  await waitFor(() => hostEval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && el.getClientRects().length > 0 && !el.disabled; })()`), selector);
  const p = await hostEval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
}
/** 칸에 글을 넣는다. 사람이 친 것처럼 input 이 일어난다. */
const fill = (selector: string, value: string) =>
  hostEval(`(() => { const i = document.querySelector(${JSON.stringify(selector)}); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
/** 고르는 칸에서 값을 고른다. 고르지 못하면 칸에 있는 값들을 글로 알린다. */
async function choose(selector: string, value: string): Promise<true> {
  const r = await hostEval(`(() => { const i = document.querySelector(${JSON.stringify(selector)}); if (!i) return 'no element'; i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('change', { bubbles: true })); return i.value === ${JSON.stringify(value)} ? true : 'options: ' + [...i.options].map((o) => o.value).join(', '); })()`);
  if (r !== true) throw new Error(`${selector} 에서 ${value} 를 고르지 못했다(${r})`);
  return true;
}
const setCheck = (selector: string, on: boolean) =>
  hostEval(`(() => { const i = document.querySelector(${JSON.stringify(selector)}); if (i.checked !== ${on}) { i.checked = ${on}; i.dispatchEvent(new Event('change', { bubbles: true })); } return true; })()`);
const text = (selector: string) => hostEval(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);
async function shot(name: string) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(r.data, 'base64'));
}
async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    results.push(`통과  ${name}`);
    console.log(`통과  ${name}`);
  } catch (e) {
    exitCode = 1;
    const line = safe(`실패  ${name}: ${(e as Error).message}`);
    results.push(line);
    console.log(line);
    await shot(`실패-${results.length}`).catch(() => {});
  }
}
/** 화면의 모든 글과 입력 칸의 값에 비밀번호가 없는지. */
async function noPasswordOnScreen(password: string) {
  const all = await hostEval(`document.documentElement.outerHTML + [...document.querySelectorAll('input, textarea, select')].map((i) => i.value).join('\\n')`);
  assert.equal(all.includes(password), false, '화면에 비밀번호가 있다');
  assert.equal(all.includes(encodeURIComponent(password)), false, '화면에 인코딩한 비밀번호가 있다');
}

try {
  await waitFor(async () => fs.existsSync(path.join(data, 'keys.json')) && coreOut.includes('Press Ctrl+C to stop.'), '코어', 60000);
  const keys = JSON.parse(fs.readFileSync(path.join(data, 'keys.json'), 'utf8'));
  const api = async (p: string, body?: unknown) => {
    const res = await fetch(`${U}${p}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${keys.human}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return res.json() as Promise<any>;
  };
  const list = await waitFor(async () => {
    const t = (await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>;
    return t.find((x) => x.type === 'page') ? t : null;
  }, '브라우저', 15000);
  ws = new WebSocket(list.find((t) => t.type === 'page')!.webSocketDebuggerUrl);
  await new Promise((r) => (ws!.onopen = r));
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id) {
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    }
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  };
  await send('Runtime.enable');
  await send('Page.enable');
  const WIDE = { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false };
  await send('Emulation.setDeviceMetricsOverride', WIDE);
  await send('Page.navigate', { url: `${U}/#key=${keys.human}` });
  await waitFor(() => hostEval(`document.getElementById('status').textContent !== '연결하는 중'`), '화면');
  await hostEval(`(() => { const b = document.getElementById('guideClose'); if (b && !document.getElementById('guidePanel').hidden) b.click(); return true; })()`);

  for (const [i, s] of servers.entries()) {
    const place = places[i];
    const t = targetOfDsn(place.dsn);
    const form = `#settingsDialog [data-login-form="${s.kind}"]`;
    const openLoginForm = async () => {
      if (!(await hostEval(`!document.getElementById('settingsDialog').hidden`))) await hostClick('#settingsOpen');
      if (!(await hostEval(`!!document.querySelector('#settingsDialog [data-database-add]')`))) await hostClick('#settingsDialog [data-add-database]');
      await hostClick(`#settingsDialog [data-database-kind="${s.kind}"]`);
      await waitFor(() => hostEval(`!!document.querySelector(${JSON.stringify(form)})`), `${s.title} 로그인 칸`);
    };
    const fillLogin = async (password: string) => {
      await fill(`${form} [data-login-host]`, t.host);
      await fill(`${form} [data-login-port]`, String(t.port));
      await fill(`${form} [data-login-user]`, t.user);
      await fill(`${form} [data-login-password]`, password);
      await setCheck(`${form} [data-login-encrypt]`, t.encrypt);
      await setCheck(`${form} [data-login-trust]`, t.trustCertificate);
    };

    await step(`${s.title}: 비밀번호가 틀리면 로그인하지 못했다고 보이거나(MySQL) 이름을 직접 적는 칸을 보이고(SQL Server), 화면에 비밀번호가 없다`, async () => {
      await openLoginForm();
      // 비밀번호 칸은 가리는 칸이고 자동 채움을 끈다
      assert.deepEqual(await hostEval(`(() => { const i = document.querySelector(${JSON.stringify(`${form} [data-login-password]`)}); return [i.type, i.getAttribute('autocomplete')]; })()`), ['password', 'off']);
      await fillLogin(`${t.password}-틀림`);
      await hostClick(`${form} [data-login-go]`);
      if (s.kind === 'mysql') {
        await waitFor(async () => /로그인하지 못했습니다/.test(await text(`${form} [role="alert"]`)), '거절 글', 20000);
      } else {
        await waitFor(() => hostEval(`!!document.querySelector(${JSON.stringify(`${form} [data-login-unlisted="login_rejected"]`)})`), '직접 적는 칸', 20000);
      }
      await hostEval(`(() => { const i = document.querySelector(${JSON.stringify(`${form} [data-login-password]`)}); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await noPasswordOnScreen(t.password);
      await shot(`${s.kind}-01-거절`);
    });

    await step(`${s.title}: 로그인하면 데이터베이스 목록이 나오고, 고른 데이터베이스를 이름을 붙여 더하면 저장소 줄에 서버, DB 이름, 사용자가 보이며 비밀번호는 없다`, async () => {
      await openLoginForm();
      await fillLogin(t.password);
      if (s.kind === 'mysql') {
        // 암호화 연결을 끄면 가로챌 수 있다는 글이 보인다. 다시 켠다
        await setCheck(`${form} [data-login-encrypt]`, false);
        await waitFor(async () => /가로챌 수 있습니다/.test(await text(`${form} [data-login-plain]`)), '암호화를 끈 경고');
        await setCheck(`${form} [data-login-encrypt]`, t.encrypt);
      }
      await hostClick(`${form} [data-login-go]`);
      await waitFor(() => hostEval(`!!document.querySelector(${JSON.stringify(`${form} select[data-login-database]`)})`), '데이터베이스 목록', 20000);
      const options = await hostEval(`[...document.querySelectorAll(${JSON.stringify(`${form} select[data-login-database] option`)})].map((o) => o.value)`);
      assert.ok(options.includes(place.name), '만든 데이터베이스가 목록에 있다');
      assert.equal(options.some((o: string) => ['mysql', 'sys', 'information_schema', 'master', 'tempdb', 'msdb', 'model'].includes(o)), false, '시스템 데이터베이스는 없다');
      await shot(`${s.kind}-02-목록`);
      assert.ok(await choose(`${form} select[data-login-database]`, place.name));
      await fill(`${form} [data-login-name]`, s.storage);
      await hostClick(`${form} [data-login-add]`);
      await waitFor(() => hostEval(`!!document.querySelector(${JSON.stringify(`#settingsDialog [data-storage-row="${s.storage}"]`)})`), '더한 저장소 줄', 60000);
      const line = await text(`#settingsDialog [data-storage-login="${s.storage}"]`);
      assert.equal(line, `${t.host}:${t.port} 의 데이터베이스 ${place.name}, 사용자 ${t.user}`);
      assert.match(await hostEval(`document.querySelector(${JSON.stringify(`#settingsDialog [data-storage-row="${s.storage}"] .st-kind-ic`)}).getAttribute('aria-label')`), new RegExp(s.title));
      assert.equal(await hostEval(`!!document.querySelector('#settingsDialog [data-database-add]')`), false, '더한 뒤에는 칸을 닫는다');
      await noPasswordOnScreen(t.password);
      const view = (await api('/api/storages')).storages.find((v: { name: string }) => v.name === s.storage);
      assert.equal(view.prefix, s.prefix);
      assert.equal(JSON.stringify(view).includes(t.password), false);
      await shot(`${s.kind}-03-더함`);
    });

    await step(`${s.title}: 저장소 줄의 접속 시험과 로그인 바꾸기(비밀번호를 비워 두면 지금 것을 쓴다)`, async () => {
      await hostClick(`#settingsDialog [data-test-storage="${s.storage}"]`);
      await waitFor(async () => /접속했습니다/.test(await text(`#settingsDialog [data-storage-row="${s.storage}"]`)), '접속 시험 결과', 30000);
      await hostClick(`#settingsDialog [data-change-login="${s.storage}"]`);
      const change = `#settingsDialog [data-storage-row="${s.storage}"] [data-login-form]`;
      await waitFor(() => hostEval(`!!document.querySelector(${JSON.stringify(change)})`), '로그인 바꾸기 칸');
      assert.equal(await hostEval(`document.querySelector(${JSON.stringify(`${change} [data-login-host]`)}).value`), t.host, '서버 주소는 채워져 있다');
      assert.equal(await hostEval(`document.querySelector(${JSON.stringify(`${change} [data-login-password]`)}).value`), '', '비밀번호는 다시 보이지 않는다');
      assert.equal(await hostEval(`document.querySelector(${JSON.stringify(`${change} [data-login-database]`)}).value`), place.name);
      await hostClick(`${change} [data-login-go]`);
      await waitFor(() => hostEval(`!!document.querySelector(${JSON.stringify(`${change} select[data-login-database]`)})`), '바꾸기의 데이터베이스 목록', 20000);
      assert.ok(await choose(`${change} select[data-login-database]`, place.name));
      await hostClick(`${change} [data-login-add]`);
      await waitFor(async () => /로그인을 바꿨습니다/.test(await text(`#settingsDialog [data-storage-row="${s.storage}"]`)), '바꿨다는 글', 60000);
      await noPasswordOnScreen(t.password);
      await shot(`${s.kind}-04-로그인-바꿈`);
    });

    await step(`${s.title}: 처음 화면에서 그 저장소를 골라 새 작업을 만들면 그 저장소에 만들어진다`, async () => {
      await hostClick('#settingsClose');
      const scope = (await hostEval(`!document.getElementById('home').hidden`)) ? '#home' : '#homeDialog';
      if (scope === '#homeDialog') await hostClick('#newWork');
      if (!(await hostEval(`!!document.querySelector('${scope} [data-kind="aic.tree"]')`))) await hostClick(`${scope} [data-more-kinds]`);
      await hostClick(`${scope} [data-kind="aic.tree"]`);
      await waitFor(() => hostEval(`!!document.querySelector('${scope} [data-home-storage]')`), '저장소 고르는 칸');
      const title = `${s.title} 작업 ${Date.now()}`;
      // 작업 목록 창은 열 때 처음 화면의 것(저장소 목록 포함)을 다시 읽는다. 다 읽은 뒤의 고르는 칸을 쓴다
      await waitFor(() => hostEval(`[...document.querySelectorAll('${scope} [data-home-storage] option')].some((o) => o.value === ${JSON.stringify(s.storage)})`), '고르는 칸에 더한 저장소');
      await fill(`${scope} [data-home-field="title"]`, title);
      assert.ok(await choose(`${scope} [data-home-storage]`, s.storage));
      await hostClick(`${scope} [data-home-create]`);
      await waitFor(async () => (await text('#workTitle')) === title, '만든 작업이 열림', 60000);
      const doc = await hostEval('documentId');
      assert.equal(doc, `${s.prefix}~doc-1`, '그 저장소의 앞 글자를 붙인 id 다');
      const docs = (await api('/api/documents')) as Array<{ id: string; title: string; storage: string }>;
      assert.deepEqual(docs.find((d) => d.id === doc), { ...docs.find((d) => d.id === doc), title, storage: s.storage });
      await shot(`${s.kind}-05-새-작업`);
    });
  }

  await step('좁은 창에서 데이터베이스 더하기 칸이 가로로 넘치지 않는다', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: false });
    // 작업 목록 창이 열려 있으면 설정 버튼을 가리므로 닫는다
    if (await hostEval(`!document.getElementById('homeDialog').hidden`)) await hostClick('#homeClose');
    await hostClick('#settingsOpen');
    await hostClick('#settingsDialog [data-add-database]');
    await hostClick(`#settingsDialog [data-database-kind="${servers[0].kind}"]`);
    await sleep(200);
    const over = await hostEval(`Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, document.querySelector('#settingsDialog .box').scrollWidth - document.querySelector('#settingsDialog .box').clientWidth)`);
    assert.ok(over <= 0, `설정 창이 가로로 ${over}px 넘친다`);
    await shot('06-좁은-창');
    await send('Emulation.setDeviceMetricsOverride', WIDE);
  });

  await step('코어의 출력과 화면에 비밀번호가 없고, 화면에 스크립트 오류가 없다', async () => {
    for (const s of servers) {
      const pw = targetOfDsn(s.dsn).password;
      assert.equal(coreOut.includes(pw), false, '코어 출력에 비밀번호가 있다');
      await noPasswordOnScreen(pw);
    }
    assert.deepEqual(problems, []);
  });
} catch (e) {
  exitCode = 1;
  console.log(safe(`중단: ${(e as Error).stack ?? (e as Error).message}`));
} finally {
  console.log(`\n${results.filter((r) => r.startsWith('통과')).length} 통과, ${results.filter((r) => r.startsWith('실패')).length} 실패. 화면 사진: ${shots}`);
  await finish();
}
