// 휴대폰에서 접속하기 창의 스위치(install-and-cli.md 12절 8번, rawdev 2026-12-25)를 실제 코어와 브라우저로 본다. npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/phone-connect.check.mjs
// 경고가 스위치 앞에 보이는지, 켜면 창을 다시 열지 않아도 QR 코드가 나오고 끄면 사라지는지, 다른 창에 열려 있는 같은 창이 따라오는지, 내부망 주소로 연 화면이
// 끄면 바로 끊기고 다시 켜면 이어지는지, 그동안 이 컴퓨터의 화면은 끊기지 않는지, 좁은 창에서 넘치지 않는지 본다. 이 컴퓨터에 192.168 주소가 없으면 QR 코드
// 대신 주소가 없다는 글을 본다. 임시 데이터 폴더와 포트 0 으로 코어를 이 프로세스에 켠다. Edge 나 Chrome 이 필요하다(AIC_BROWSER). 화면 사진에는 임시
// 코어의 접속 구분자가 든 QR 코드가 찍히고, 그 코어는 끝나면 없어진다.
import '../test-env.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lanAddresses } from '../../packages/core/src/auth/auth.ts';
import { startCore } from '../../packages/core/src/start.ts';

process.env.AIC_NO_BROWSER = '1';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find((p) => fs.existsSync(p));
if (!browserPath) {
  console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다');
  process.exit(2);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-phone-check-'));
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(shots, { recursive: true });
const core = await startCore({ port: 0, data: path.join(tmp, 'data'), language: 'ko', pluginDirs: [path.join(root, 'packages')], openScreen: () => true, log: () => {}, error: () => {} });
const own = lanAddresses()[0];
const profile = path.join(tmp, 'profile');
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--window-size=1300,900', 'about:blank'], { stdio: 'ignore' });

let exitCode = 0;
let passed = 0;
const tabs = [];
const problems = [];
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
    await sleep(60);
  }
  throw new Error(`기다리다 끝남: ${what}${last ? ` (${last.message})` : ''}`);
}
let debug = '';
/** 탭 하나. streams 는 지금 열린 알림 연결(웹소켓)이고 cuts 는 끊긴 수다. */
async function openTab(url) {
  const made = await (await fetch(`http://127.0.0.1:${debug}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(made.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const waiting = new Map();
  const sockets = new Set();
  const tab = { ws, streams: 0, cuts: 0 };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    }
    if (m.method === 'Network.webSocketFrameReceived' && !sockets.has(m.params.requestId)) {
      sockets.add(m.params.requestId);
      tab.streams += 1;
    }
    if (m.method === 'Network.webSocketClosed' && sockets.delete(m.params.requestId)) {
      tab.streams -= 1;
      tab.cuts += 1;
    }
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  };
  tab.send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const i = ++id;
      waiting.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  tab.eval = async (expression) => {
    const r = await tab.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  tab.click = async (selector) => {
    await waitFor(() => tab.eval(`document.querySelector(${JSON.stringify(selector)})?.getClientRects().length > 0`), selector);
    await tab.send('Page.bringToFront');
    const p = await tab.eval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await tab.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
  };
  tab.state = () => tab.eval(`document.querySelector('#phoneBody [data-phone-state]')?.getAttribute('data-phone-state') ?? null`);
  tab.shot = async (name) => fs.writeFileSync(path.join(shots, `phone-connect-${name}.png`), Buffer.from((await tab.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  await tab.send('Runtime.enable');
  await tab.send('Network.enable');
  await tab.send('Page.enable');
  await tab.send('Page.navigate', { url });
  await waitFor(() => tab.eval(`document.getElementById('home')?.getClientRects().length > 0`), '처음 화면', 20000);
  await waitFor(() => tab.streams > 0, '알림 연결', 20000);
  tabs.push(tab);
  return tab;
}
async function step(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`통과  ${name}`);
  } catch (e) {
    exitCode = 1;
    console.log(`실패  ${name}: ${e.message}`);
    await tabs[0]?.shot(`실패-${passed}`).catch(() => {});
  }
}
const ON = own ? 'lan' : 'no-address';

try {
  debug = await waitFor(() => fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0], '브라우저');
  const here = await openTab(`${core.url}/#key=${core.keys.human}`);
  const other = await openTab(`${core.url}/#key=${core.keys.human}`);

  await step('켜기 전: 경고가 스위치 앞에 보이고, 스위치가 꺼져 있고, QR 코드와 주소와 명령이 없다', async () => {
    for (const t of [here, other]) {
      await t.click('#phoneOpen');
      await waitFor(async () => (await t.state()) === 'local', '꺼진 상태');
    }
    const [warned, on, qr, texts] = await here.eval(`(() => { const w = document.querySelector('[data-phone-warning]'), s = document.querySelector('[data-phone-switch]'); return [w.getBoundingClientRect().bottom <= s.getBoundingClientRect().top && w.innerText.includes('암호화되지 않습니다'), s.checked, !!document.querySelector('[data-phone-qr]'), document.querySelectorAll('[data-phone-text]').length]; })()`);
    assert.deepEqual([warned, on, qr, texts], [true, false, false, 0]);
    await here.send('Page.bringToFront');
    await here.shot('01-꺼짐');
  });

  await step('스위치를 켜면 창을 다시 열지 않아도 QR 코드가 나오고, 다른 창도 따라온다. 스위치의 초점이 남는다', async () => {
    await here.click('[data-phone-switch]');
    for (const t of [here, other]) await waitFor(async () => (await t.state()) === ON, '켜진 상태');
    for (const t of [here, other]) assert.deepEqual(await t.eval(`[document.querySelector('[data-phone-switch]').checked, !!document.querySelector('[data-phone-qr]')]`), [true, Boolean(own)]);
    if (own) assert.ok((await here.eval(`document.querySelector('[data-phone-text="url"]').value`)).startsWith(`http://${own}:${core.server.port}/#key=`));
    assert.equal(await here.eval(`document.activeElement?.hasAttribute('data-phone-switch')`), true);
    await here.shot('02-켜짐');
    await here.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await here.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 700, deviceScaleFactor: 1, mobile: true });
    await sleep(200);
    assert.equal(await here.eval(`document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#phoneDialog *')].every((e) => e.getBoundingClientRect().right <= innerWidth + 1)`), true, '좁은 창에서 넘치지 않는다');
    await here.shot('03-어두운-좁은-창');
    await here.send('Emulation.clearDeviceMetricsOverride');
    await here.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  });

  if (own) {
    await step('내부망 주소로 연 화면은 끄면 바로 끊기고, 다시 켜면 이어진다. 이 컴퓨터의 화면은 그대로다', async () => {
      const phone = await openTab(`http://${own}:${core.server.port}/#key=${core.keys.human}`);
      assert.equal(await phone.eval(`document.getElementById('phoneOpen').hidden`), true, '원격 화면에는 버튼이 없다');
      await here.click('[data-phone-switch]');
      await waitFor(() => phone.streams === 0 && phone.cuts > 0, '끊김', 2000);
      for (const t of [here, other]) await waitFor(async () => (await t.state()) === 'local', '꺼진 상태');
      assert.deepEqual(await here.eval(`[!!document.querySelector('[data-phone-qr]'), document.querySelectorAll('[data-phone-text]').length]`), [false, 0]);
      // 다른 창에서 켠다
      await other.click('[data-phone-switch]');
      for (const t of [here, other]) await waitFor(async () => (await t.state()) === 'lan', '켜진 상태');
      await waitFor(() => phone.streams > 0, '다시 이음', 20000);
    });
  }

  await step('창을 닫으면 지우고, 다시 열면 지금 상태다. 키보드로도 끈다. 이 컴퓨터의 화면은 한 번도 끊기지 않았다', async () => {
    await here.click('[data-phone-action="close"]');
    assert.equal(await here.eval(`document.getElementById('phoneBody').children.length`), 0);
    await here.click('#phoneOpen');
    await waitFor(async () => (await here.state()) === ON, '켜진 상태');
    await here.eval(`document.querySelector('[data-phone-switch]').focus()`);
    for (const type of ['keyDown', 'keyUp']) await here.send('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', text: type === 'keyDown' ? ' ' : undefined, windowsVirtualKeyCode: 32 });
    for (const t of [here, other]) await waitFor(async () => (await t.state()) === 'local', '꺼진 상태');
    assert.equal(core.server.lan().on, false);
    for (const t of [here, other]) assert.equal(t.cuts, 0);
  });

  await step('화면에 스크립트 오류가 없다', async () => assert.deepEqual(problems, []));
} catch (e) {
  exitCode = 1;
  console.log(`중단: ${e.stack ?? e.message}`);
} finally {
  console.log(`\n${passed} 통과. 화면 사진: ${shots}`);
  // Windows 에서는 kill 만으로 브라우저가 남는다. 먼저 스스로 끄게 한다
  if (tabs[0]) await Promise.race([tabs[0].send('Browser.close').catch(() => undefined), sleep(1500)]);
  browser.kill();
  await core.close().catch(() => undefined);
  await sleep(500);
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    // 브라우저가 파일을 놓기 전이면 임시 폴더는 남는다
  }
  process.exit(exitCode);
}
