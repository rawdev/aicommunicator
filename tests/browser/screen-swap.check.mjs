// 작업을 바꾸거나 화면을 떠났다 다시 열 때를 실제 브라우저로 본다. npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/screen-swap.check.mjs
// 앞 작업의 플러그인 화면이 올라오는 동안 다른 작업을 열어도 새 작업의 화면이 나오고, 같은 탭에서 여러 번 떠났다 다시 열어도, 탭을 여럿 열어도 멈추지
// 않는다.
// 임시 데이터 폴더와 포트 0 으로 코어를 이 프로세스에 켠다. Edge 나 Chrome 이 필요하다(AIC_BROWSER).
import '../test-env.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startCore } from '../../packages/core/src/start.ts';

process.env.AIC_NO_BROWSER = '1';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find((p) => fs.existsSync(p));
if (!browserPath) {
  console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다');
  process.exit(2);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-swap-check-'));
const core = await startCore({ port: 0, data: path.join(tmp, 'data'), language: 'ko', pluginDirs: [path.join(root, 'packages')], openScreen: () => true, log: () => {}, error: () => {} });
const profile = path.join(tmp, 'profile');
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore' });

let exitCode = 0;
let passed = 0;
let ws = null;
let id = 0;
const waiting = new Map();
const problems = [];
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const i = ++id;
  waiting.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
  ws.send(JSON.stringify({ id: i, method, params }));
});
async function waitFor(fn, what, ms = 20000) {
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
async function hostEval(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function step(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`통과  ${name}`);
  } catch (e) {
    exitCode = 1;
    console.log(`실패  ${name}: ${e.message}`);
  }
}

try {
  const port = await waitFor(() => fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0], '브라우저');
  const tab = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page'), '탭');
  ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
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
  const make = async (title, plugin) => (await (await fetch(`${core.url}/api/documents`, { method: 'POST', headers: { authorization: `Bearer ${core.keys.human}`, 'content-type': 'application/json' }, body: JSON.stringify({ title, plugin }) })).json()).documentId;
  const first = await make('앞 작업', 'aic.process-log');
  const second = await make('새 작업', 'aic.chat-summary');
  const go = (url) => send('Page.navigate', { url });
  const screen = `${core.url}/#key=${core.keys.human}`;
  const shown = (doc) => waitFor(() => hostEval(`documentId === ${JSON.stringify(doc)} && frameReady && frame.getAttribute('data-for') === ${JSON.stringify(`${doc} p1`)}`), '플러그인 화면', 5000);

  await step('같은 탭에서 여덟 번 떠났다 다시 열어도 화면이 나온다', async () => {
    for (let i = 0; i < 8; i++) {
      await go('about:blank');
      await go(screen);
      await waitFor(() => hostEval('frameReady'), `${i + 1}번째 화면`, 5000);
    }
  });

  await step('뒤로 가기로 돌아온 화면은 알림을 다시 잇는다', async () => {
    await hostEval('window.__left = true');
    await go('about:blank');
    await waitFor(() => hostEval(`location.href === 'about:blank'`), '빈 화면');
    await sleep(300);
    await hostEval('setTimeout(() => history.back(), 0)');
    await waitFor(() => hostEval('stream && globalStream && !stream.signal.aborted && !globalStream.signal.aborted && frameReady'), '알림 연결', 5000);
    console.log(`      브라우저가 남겨 둔 화면으로 돌아왔는가: ${await hostEval('window.__left === true')}`);
  });

  await step('앞 작업의 화면이 올라오는 동안 다른 작업을 열어도 새 작업의 화면이 나온다', async () => {
    for (let i = 0; i < 40; i++) {
      const [from, to, name] = i % 2 ? [second, first, 'process-log'] : [first, second, 'chat-summary'];
      await hostEval(`new Promise((done) => { frame.removeAttribute('data-for'); openDocument('${from}'); const look = () => (frame.getAttribute('data-for') === '${from} p1' ? setTimeout(() => done(openDocument('${to}')), ${(i * 7) % 130}) : setTimeout(look, 0)); look(); })`);
      await shown(to);
      const urls = (await send('Target.getTargets')).targetInfos.filter((x) => x.type === 'iframe').map((x) => x.url);
      assert.ok(urls.length > 0 && urls.every((u) => u.includes(name)), `${i + 1}번째: ${urls.map((u) => new URL(u).pathname).join(', ')}`);
    }
  });

  await step('탭을 여덟 개 더 열어 두어도 모두 화면이 나온다', async () => {
    const tabs = [];
    try {
      for (let i = 0; i < 8; i++) {
        tabs.push((await send('Target.createTarget', { url: screen })).targetId);
        // 저마다 플러그인 화면(iframe)이 하나씩 있다. 이 탭의 것까지 하나 많다
        await waitFor(async () => (await send('Target.getTargets')).targetInfos.filter((x) => x.type === 'iframe').length >= i + 2, `${i + 1}번째 탭`, 6000);
      }
    } finally {
      for (const targetId of tabs) await send('Target.closeTarget', { targetId });
    }
  });

  await step('화면에 스크립트 오류가 없다', async () => assert.deepEqual(problems, []));
} catch (e) {
  exitCode = 1;
  console.log(`중단: ${e.stack ?? e.message}`);
} finally {
  console.log(`\n${passed} 통과`);
  if (ws) await Promise.race([send('Browser.close').catch(() => undefined), sleep(1500)]);
  browser.kill();
  await Promise.race([core.close().catch(() => undefined), sleep(3000)]);
  await sleep(500);
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    // 브라우저가 파일을 놓기 전이면 임시 폴더는 남는다
  }
  process.exit(exitCode);
}
