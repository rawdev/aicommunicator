// 새 버전 알림(035 14절)을 실제 브라우저로 본다. npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/updates.check.mts
// 가짜 npm(AIC_UPDATE_REGISTRY)과 가짜 등록 사이트를 이 프로세스에 켜고, 그 사이트에서 받아 설치한 플러그인(rawdev.tree)이 있는 임시 데이터
// 폴더로 코어를 켠다(설치 패키지 0.1.0 인 것처럼 currentVersion 을 준다). 화면 위쪽에 알림 한 줄이 보이는지, 누르면 터미널 명령과 [복사] 가
// 열리고 설치하는 버튼은 없는지, [닫기] 가 그 버전들을 localStorage 에 남겨 다시 열어도 보이지 않는지, 더 새 버전이 나오면 다시 보이는지,
// 영어 화면과 좁은 창을 본다. 같은 줄의 사이트 소식(GET /api/home)과 사이트의 글(새소식과 공지), 플러그인 창 아래의 링크 둘도 본다. Edge 나 Chrome 이 필요하다. 다른 곳에 있으면 AIC_BROWSER 에 경로를 적는다. 포트는 AIC_PORT(기본 4491)와
// 그다음 번호(브라우저 조종)를 쓴다. 화면 사진은 AIC_SHOTS 폴더에 남긴다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { updateCheckFile } from '../../packages/core/src/registry/updates.ts';
import { startCore, type RunningCore } from '../../packages/core/src/start.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const packages = path.join(root, 'packages');
const PORT = Number(process.env.AIC_PORT ?? 4491);
const DEBUG = PORT + 1;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-updates-check-'));
const data = path.join(tmp, 'data');
const shots = process.env.AIC_SHOTS ?? path.join(tmp, 'shots');
fs.mkdirSync(shots, { recursive: true });

// ---- 가짜 npm 과 가짜 등록 사이트 ----
const npmServer = http.createServer((req, res) => {
  res.writeHead(req.url === '/aicommunicator/latest' ? 200 : 404, { 'content-type': 'application/json' });
  res.end(req.url === '/aicommunicator/latest' ? JSON.stringify({ name: 'aicommunicator', version: '0.2.0' }) : '{}');
});
// 사이트 소식(GET /api/home, rawdev 2026-12-15). 이 브라우저가 처음 읽은 것은 본 것으로 두므로 처음에는 보이지 않는다. 사이트의 글(news, rawdev
// 2026-12-16)도 고정된 공지가 아닌 새소식 하나라 처음에는 보이지 않는다
const SITE_HOME = {
  popular: [{ id: 'maker.chart', title: 'Chart maker', publishedAt: '2026-11-20T00:00:00.000Z', suspended: null }],
  official: [],
  recent: [{ id: 'rawdev.novel', title: 'Novel board', publishedAt: '2026-11-28T00:00:00.000Z', suspended: null }],
  news: [{ id: 1, kind: 'news', title: 'News starts', publishedAt: '2026-12-16T00:00:00.000Z', pinnedUntil: null }],
};
const siteServer = http.createServer((req, res) => {
  if (req.url === '/api/home') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return void res.end(JSON.stringify(SITE_HOME));
  }
  if (req.url === '/api/plugins/rawdev.tree') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return void res.end(JSON.stringify({ id: 'rawdev.tree', owner: 'rawdev', createdAt: '2026-11-01T00:00:00.000Z', latest: '9.0.0', versions: [] }));
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { code: 'not_found', message: '없다' } }));
});
await new Promise<void>((r) => npmServer.listen(0, '127.0.0.1', () => r()));
await new Promise<void>((r) => siteServer.listen(0, '127.0.0.1', () => r()));
const siteUrl = `http://127.0.0.1:${(siteServer.address() as AddressInfo).port}`;
process.env.AIC_UPDATE_REGISTRY = `http://127.0.0.1:${(npmServer.address() as AddressInfo).port}`;
delete process.env.AIC_NO_UPDATE_CHECK;

// ---- 데이터 폴더: 그 사이트에서 받아 설치한 rawdev.tree(plugin-tree 의 빌드를 다른 id 로 복사) ----
const tree = JSON.parse(fs.readFileSync(path.join(packages, 'plugin-tree', 'manifest.json'), 'utf8'));
const dir = path.join(data, 'plugins', 'plugin-rawdev.tree');
fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
fs.mkdirSync(path.join(dir, 'ui'), { recursive: true });
fs.copyFileSync(path.join(packages, 'plugin-tree', tree.logic), path.join(dir, tree.logic));
for (const f of ['index.html', 'icon.svg']) fs.copyFileSync(path.join(packages, 'plugin-tree', 'ui', f), path.join(dir, 'ui', f));
fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...tree, id: 'rawdev.tree', title: '내 트리', manual: undefined, samples: undefined }));
const digest = createHash('sha256').update(fs.readFileSync(path.join(dir, tree.logic), 'utf8')).digest('hex');
fs.writeFileSync(
  path.join(data, 'plugins', 'installed.json'),
  JSON.stringify({ plugins: { 'rawdev.tree': { id: 'rawdev.tree', version: tree.version, sha256: 'c'.repeat(64), digest, source: `${siteUrl}/files/x.tgz`, registry: siteUrl, direct: true, installedAt: '2026-11-30T00:00:00.000Z' } } }),
);
fs.writeFileSync(path.join(data, 'registry.json'), JSON.stringify({ url: siteUrl, logins: {} }));

let core: RunningCore | null = null;
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, '--window-size=1300,900', 'about:blank'], { stdio: 'ignore' });

let exitCode = 0;
let ws: WebSocket | null = null;
let id = 0;
const waiting = new Map<number, (m: { error?: { message: string }; result?: any }) => void>();
const problems: string[] = [];

function send(method: string, params: Record<string, unknown> = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    const i = ++id;
    waiting.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws!.send(JSON.stringify({ id: i, method, params }));
  });
}

async function finish() {
  // Windows 에서는 kill 만으로 브라우저가 남아 다음 실행이 같은 포트의 옛 브라우저에 붙는다. 먼저 스스로 끄게 한다
  if (ws) await Promise.race([send('Browser.close').catch(() => undefined), sleep(1500)]);
  browser.kill();
  await core?.close().catch(() => undefined);
  npmServer.close();
  siteServer.close();
  setTimeout(() => {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      // 브라우저가 파일을 놓기 전이면 임시 폴더는 남는다
    }
    process.exit(exitCode);
  }, 500);
}

async function waitFor<T>(fn: () => Promise<T> | T, what: string, ms = 10000): Promise<T> {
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
const visible = (selector: string) => hostEval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && el.getClientRects().length > 0; })()`);
async function hostClick(selector: string) {
  await waitFor(() => visible(selector), selector);
  const p = await hostEval(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
}
async function shot(name: string) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(r.data, 'base64'));
}
const results: string[] = [];
async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    results.push(`통과  ${name}`);
    console.log(`통과  ${name}`);
  } catch (e) {
    exitCode = 1;
    results.push(`실패  ${name}: ${(e as Error).message}`);
    console.log(`실패  ${name}: ${(e as Error).message}`);
    await shot(`실패-${results.length}`).catch(() => {});
  }
}

try {
  core = await startCore({ port: PORT, data, pluginDirs: [packages, path.join(data, 'plugins')], language: 'ko', currentVersion: '0.1.0', log: () => undefined, error: (l) => console.error(l) });
  const U = core.url;
  const human = core.keys.human;

  const list = await waitFor(async () => {
    const t = (await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>;
    return t.find((x) => x.type === 'page') ? t : null;
  }, '브라우저', 15000);
  ws = new WebSocket(list.find((t) => t.type === 'page')!.webSocketDebuggerUrl);
  await new Promise((r) => {
    ws!.onopen = r;
  });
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
  await send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false });
  // 같은 주소로 옮기면 # 뒤만 바뀌어 화면을 다시 읽지 않는다. 빈 쪽을 거쳐 처음부터 연다
  const open = async () => {
    // 언어를 바꾸면 화면이 스스로 다시 열리므로, 빈 쪽에 머물 때까지 다시 옮긴다
    await waitFor(async () => {
      await send('Page.navigate', { url: 'about:blank' });
      await sleep(200);
      return hostEval(`location.href === 'about:blank'`);
    }, '빈 쪽');
    await send('Page.navigate', { url: `${U}/#key=${human}` });
    await waitFor(() => hostEval(`document.getElementById('status').textContent !== '연결하는 중' && document.getElementById('status').textContent !== 'Connecting'`), '화면', 15000);
  };
  const lineText = () => hostEval(`document.querySelector('#updateLine [data-update="toggle"]')?.textContent ?? ''`);
  await open();

  await step('화면 위쪽에 알림 한 줄이 보인다(설치 패키지의 새 버전과 새 플러그인 수). 플러그인 화면과 겹치지 않는다', async () => {
    await waitFor(() => visible('#updateLine'), '알림 줄', 10000);
    assert.equal(await lineText(), '새 버전이 있습니다: aicommunicator 0.2.0, 플러그인 1개');
    assert.equal(await hostEval(`document.getElementById('updateLine').getAttribute('role')`), 'note');
    assert.equal(await hostEval(`document.getElementById('storageNote').nextElementSibling.id`), 'updateLine');
    assert.equal(await hostEval(`getComputedStyle(document.getElementById('updateLine')).position`), 'static');
    const gap = await hostEval(`document.getElementById('main').getBoundingClientRect().top - document.getElementById('updateLine').getBoundingClientRect().bottom`);
    assert.ok(gap >= -0.5, `플러그인 화면과 겹친다(${gap}px)`);
    const height = await hostEval(`document.getElementById('updateLine').getBoundingClientRect().height`);
    assert.ok(height < 40, `닫혀 있을 때는 한 줄이다(${height}px)`);
    assert.equal(await visible('#updateLine [data-update="body"]'), false, '처음에는 명령이 접혀 있다');
    await shot('1-알림');
  });

  await step('누르면 터미널 명령과 [복사] 가 열린다. 설치하는 버튼은 없다. 다시 누르면 접힌다', async () => {
    await hostClick('#updateLine [data-update="toggle"]');
    await waitFor(() => visible('#updateLine [data-update="body"]'), '명령');
    assert.equal(await hostEval(`document.querySelector('#updateLine [data-update="toggle"]').getAttribute('aria-expanded')`), 'true');
    // 끄는 명령이 설치보다 먼저다(Windows 에서는 켜진 코어가 올린 파일을 바꿀 수 없다, 035 14절 22번)
    assert.deepEqual(await hostEval(`[...document.querySelectorAll('#updateLine [data-update-command]')].map((x) => x.value)`), ['aic stop', 'npm i -g aicommunicator', 'aic start', 'aic plugin update']);
    assert.ok(await hostEval(`[...document.querySelectorAll('#updateLine [data-update-command]')].every((x) => x.readOnly)`), '명령 칸은 고칠 수 없다');
    assert.equal(await hostEval(`document.querySelector('#updateLine [data-update-plugin="rawdev.tree"]').textContent`), `내 트리 (rawdev.tree): ${tree.version} 에서 9.0.0 로`);
    // 이 컴퓨터의 등록 사이트에서 받은 플러그인은 사이트의 그 플러그인 쪽으로 새 창에서 간다
    assert.deepEqual(await hostEval(`(() => { const a = document.querySelector('#updateLine [data-update-page="rawdev.tree"]'); return [a.tagName, a.href, a.target, a.rel]; })()`), ['A', `${siteUrl}/plugins/rawdev.tree`, '_blank', 'noopener noreferrer']);
    // 처음 읽은 사이트 소식은 본 것으로 두어 보이지 않는다
    assert.equal(await hostEval(`document.querySelectorAll('#updateLine [data-site-news]').length`), 0);
    assert.deepEqual(JSON.parse(await hostEval(`localStorage.getItem('aic-site-news-seen')`)), ['rawdev.novel', 'maker.chart']);
    const text = await hostEval(`document.querySelector('#updateLine [data-update="body"]').textContent`);
    assert.match(text, /aicommunicator 0\.2\.0 이 나왔습니다\. 지금 쓰는 버전은 0\.1\.0 입니다/);
    assert.match(text, /AIC 는 알리기만 하고 아무것도 설치하지 않습니다\./);
    const buttons = await hostEval(`[...document.querySelectorAll('#updateLine button')].map((b) => b.textContent)`);
    assert.deepEqual(buttons.filter((b: string) => b !== '복사').sort(), ['닫기', '새 버전이 있습니다: aicommunicator 0.2.0, 플러그인 1개'].sort(), `알림에는 [복사], 여닫기, [닫기] 만 있다: ${buttons.join(', ')}`);
    assert.equal(buttons.filter((b: string) => b === '복사').length, 4);
    await hostClick('#updateLine [data-guide-copy="설치 명령"]');
    await waitFor(async () => (await hostEval(`document.querySelector('#updateLine [data-guide-copy="설치 명령"]').parentElement.querySelector('.guide-done')?.textContent ?? ''`)) !== '', '복사 결과');
    await shot('2-명령');
    await hostClick('#updateLine [data-update="toggle"]');
    await waitFor(async () => !(await visible('#updateLine [data-update="body"]')), '접힘');
    assert.equal(await hostEval(`document.activeElement?.dataset?.update`), 'toggle', '여닫은 뒤에도 그 버튼에 포커스가 있다');
  });

  await step('[닫기] 는 그 버전들을 localStorage 에 남긴다. 화면을 다시 열어도 보이지 않는다', async () => {
    await hostClick('#updateLine [data-update="close"]');
    await waitFor(async () => !(await visible('#updateLine')), '닫힘');
    assert.deepEqual(JSON.parse(await hostEval(`localStorage.getItem('aic-updates-closed')`)), ['aicommunicator@0.2.0', 'rawdev.tree@9.0.0']);
    await open();
    // 화면이 /api/updates 를 읽을 시간을 준다
    await sleep(1500);
    assert.equal(await visible('#updateLine'), false);
  });

  await step('더 새 버전이 나오면(update-check.json 이 바뀜) 다시 보인다', async () => {
    const file = JSON.parse(fs.readFileSync(updateCheckFile(data), 'utf8'));
    file.npm.latest = '0.3.0';
    fs.writeFileSync(updateCheckFile(data), JSON.stringify(file));
    await open();
    await waitFor(() => visible('#updateLine'), '다시 보이는 알림', 10000);
    assert.equal(await lineText(), '새 버전이 있습니다: aicommunicator 0.3.0, 플러그인 1개');
  });

  await step('영어 화면은 영어로 보인다', async () => {
    const res = await fetch(`${U}/api/settings/language`, { method: 'POST', headers: { authorization: `Bearer ${human}`, 'content-type': 'application/json' }, body: JSON.stringify({ language: 'en' }) });
    assert.equal(res.status, 200);
    await open();
    await waitFor(() => visible('#updateLine'), '알림 줄(영어)', 10000);
    assert.equal(await lineText(), 'New version available: aicommunicator 0.3.0, 1 plugin(s)');
    await hostClick('#updateLine [data-update="toggle"]');
    const text = await hostEval(`document.querySelector('#updateLine [data-update="body"]').textContent`);
    assert.match(text, /aicommunicator 0\.3\.0 is out\. You are using 0\.1\.0\./);
    assert.equal(await hostEval(`document.querySelector('#updateLine [data-update-plugin="rawdev.tree"]').textContent`), `내 트리 (rawdev.tree): ${tree.version} to 9.0.0`);
    assert.equal(await hostEval(`document.getElementById('updateLine').getAttribute('aria-label')`), 'New version notice');
    await shot('3-영어');
  });

  await step('좁은 창(375px)에서도 가로로 넘치지 않는다', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 800, deviceScaleFactor: 1, mobile: true });
    await open();
    await waitFor(() => visible('#updateLine'), '알림 줄(좁은 창)', 10000);
    await hostClick('#updateLine [data-update="toggle"]');
    await waitFor(() => visible('#updateLine [data-update="body"]'), '명령(좁은 창)');
    const over = await hostEval(`(() => { const r = document.getElementById('updateLine').getBoundingClientRect(); return { right: r.right, width: innerWidth, scroll: document.documentElement.scrollWidth }; })()`);
    assert.ok(over.right <= over.width + 0.5 && over.scroll <= over.width, JSON.stringify(over));
    await shot('4-좁은창');
  });

  await step('사이트에 새 플러그인이 생기면 같은 줄에 알리고, 펼치면 이름이 글로만 들어간 새 창 링크다. [닫기] 가 id 를 남긴다', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false });
    // 코어가 하루 한 번 읽어 둔 소식에 새 항목이 생긴 것처럼 파일을 바꾼다. 이름에는 태그처럼 보이는 글을 넣는다
    const evil = '<img src=x onerror="window.__evil=1">New maker';
    const file = JSON.parse(fs.readFileSync(updateCheckFile(data), 'utf8'));
    assert.deepEqual(file.news.items.map((x: { id: string }) => x.id), ['rawdev.novel', 'maker.chart'], '켠 코어가 소식을 읽어 두었다');
    file.news.items.unshift({ id: 'maker.new', title: evil, publishedAt: '2026-12-15T00:00:00.000Z' });
    fs.writeFileSync(updateCheckFile(data), JSON.stringify(file));
    await open();
    await waitFor(async () => (await lineText()).includes('plugin site'), '소식이 붙은 알림 줄', 10000);
    assert.equal(await lineText(), `New version available: aicommunicator 0.3.0, 1 plugin(s). New on the plugin site: ${evil}`, '수가 아니라 이름을 적는다');
    assert.equal(await hostEval(`document.querySelector('#updateLine [data-update="toggle"]').children.length`), 0, '줄의 이름은 글로만 들어간다');
    // 공지가 없는 줄은 흐르지 않고 긴 글은 줄임표로 끝난다
    assert.equal(await hostEval(`getComputedStyle(document.querySelector('#updateLine [data-update="toggle"]')).textOverflow`), 'ellipsis');
    // 공지가 없으면 흐르지 않는다
    assert.equal(await hostEval(`document.querySelector('#updateLine [data-update="marquee"]')`), null, '공지가 없으면 흐르는 칸이 없다');
    assert.equal(await hostEval(`getComputedStyle(document.querySelector('#updateLine [data-update="toggle"]')).animationName`), 'none');
    const height = await hostEval(`document.getElementById('updateLine').getBoundingClientRect().height`);
    assert.ok(height < 40, `닫혀 있을 때는 한 줄이다(${height}px)`);
    await hostClick('#updateLine [data-update="toggle"]');
    await waitFor(() => visible('#updateLine [data-site-news="maker.new"]'), '소식 목록');
    const link = await hostEval(`(() => { const a = document.querySelector('#updateLine [data-site-news-link="maker.new"]'); return { tag: a.tagName, href: a.href, target: a.target, rel: a.rel, text: a.textContent, kids: a.children.length }; })()`);
    assert.deepEqual(link, { tag: 'A', href: `${siteUrl}/plugins/maker.new`, target: '_blank', rel: 'noopener noreferrer', text: evil, kids: 0 });
    assert.equal(await hostEval(`document.querySelectorAll('#updateLine img').length`), 0);
    assert.equal(await hostEval(`window.__evil ?? null`), null);
    assert.deepEqual(await hostEval(`(() => { const a = document.querySelector('#updateLine [data-site-home]'); return [a.href, a.target, a.textContent]; })()`), [`${siteUrl}/`, '_blank', 'Find more plugins']);
    await shot('5-사이트소식');
    await hostClick('#updateLine [data-update="close"]');
    await waitFor(async () => !(await visible('#updateLine')), '닫힘');
    assert.deepEqual(JSON.parse(await hostEval(`localStorage.getItem('aic-site-news-seen')`)).sort(), ['maker.chart', 'maker.new', 'rawdev.novel']);
    await open();
    await sleep(1500);
    assert.equal(await visible('#updateLine'), false, '다시 열어도 보이지 않는다');
  });

  await step('사이트에 새 글(새소식과 공지)이 생기면 같은 줄에 알리고, 펼치면 제목이 글로만 들어간 새 창 링크와 모든 소식 링크다. [닫기] 가 글 번호를 남긴다', async () => {
    assert.deepEqual(JSON.parse(await hostEval(`localStorage.getItem('aic-site-posts-seen')`)), [1], '처음 읽은 새소식은 본 것으로 두었다');
    // 코어가 하루 한 번 읽어 둔 글에 새 글 둘이 생긴 것처럼 파일을 바꾼다. 공지의 제목에는 태그처럼 보이는 글을 넣는다
    const evil = '<img src=x onerror="window.__evilPost=1">Security notice';
    const file = JSON.parse(fs.readFileSync(updateCheckFile(data), 'utf8'));
    assert.deepEqual(file.posts.items.map((x: { id: number }) => x.id), [1], '켠 코어가 글을 읽어 두었다');
    file.posts.items.unshift(
      { id: 3, kind: 'notice', title: evil, publishedAt: '2026-12-16T01:00:00.000Z', pinnedUntil: '2099-01-01T00:00:00.000Z' },
      { id: 2, kind: 'news', title: 'AIC 1.20 is out', publishedAt: '2026-12-16T00:30:00.000Z', pinnedUntil: null },
    );
    fs.writeFileSync(updateCheckFile(data), JSON.stringify(file));
    await open();
    await waitFor(async () => (await lineText()).includes('AIC 1.20'), '글이 붙은 알림 줄', 10000);
    assert.equal(await lineText(), `Plugin site news: [Notice] ${evil} | AIC 1.20 is out`, '수가 아니라 제목들을 공지 먼저 잇는다');
    // 공지가 있으면 줄의 글이 흐른다. 줄의 너비 안에서만 흐르고 줄 높이는 그대로이고 [닫기] 는 제자리에서 눌린다.
    // 이 컴퓨터가 움직임을 줄이는 설정이면 브라우저도 따르므로, 움직임을 줄이지 않는 설정을 먼저 흉내 내고 다시 그린다
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await open();
    await waitFor(async () => (await lineText()).includes('AIC 1.20'), '글이 붙은 알림 줄(다시 열기)', 10000);
    const flow = await hostEval(`(() => {
      const b = document.querySelector('#updateLine [data-update="toggle"]');
      const t = document.querySelector('#updateLine [data-update="marquee"]');
      const c = document.querySelector('#updateLine [data-update="close"]').getBoundingClientRect();
      const top = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2);
      return {
        cls: b.className, name: getComputedStyle(t).animationName, state: getComputedStyle(t).animationPlayState, overflow: getComputedStyle(b).overflow,
        duration: t.style.getPropertyValue('--update-marquee-duration'), delay: t.style.getPropertyValue('--update-marquee-delay'),
        within: b.getBoundingClientRect().right <= c.left + 0.5, closeOnTop: top?.dataset?.update === 'close',
        height: document.getElementById('updateLine').getBoundingClientRect().height, hidden: document.querySelectorAll('#updateLine [aria-hidden]').length,
        speed: t.offsetWidth / parseFloat(t.style.getPropertyValue('--update-marquee-duration')),
      };
    })()`);
    assert.equal(flow.cls, 'update-toggle update-marquee', JSON.stringify(flow));
    assert.equal(flow.name, 'update-marquee', JSON.stringify(flow));
    assert.equal(flow.overflow, 'hidden', JSON.stringify(flow));
    assert.match(flow.duration, /^\d+(\.\d+)?s$/, JSON.stringify(flow));
    assert.match(flow.delay, /^-\d+(\.\d+)?s$/, '처음에는 글이 왼쪽 끝에서 시작한다');
    assert.ok(flow.speed > 60 && flow.speed < 80, `초당 70px 쯤이다(${flow.speed})`);
    assert.ok(flow.within && flow.closeOnTop, `흐르는 글이 [닫기] 를 덮지 않는다: ${JSON.stringify(flow)}`);
    assert.ok(flow.height < 40, `흘러도 한 줄이다(${flow.height}px)`);
    assert.equal(flow.hidden, 0, '글을 겹쳐 넣지 않는다');
    // 실제로 움직인다
    const x1 = await hostEval(`document.querySelector('#updateLine [data-update="marquee"]').getBoundingClientRect().left`);
    await sleep(400);
    const x2 = await hostEval(`document.querySelector('#updateLine [data-update="marquee"]').getBoundingClientRect().left`);
    assert.ok(x2 < x1 - 5, `왼쪽으로 흐른다(${x1} 에서 ${x2})`);
    await shot('5b-공지흐름');
    // 마우스를 올리면 멈춘다
    const mid = await hostEval(`(() => { const r = document.querySelector('#updateLine [data-update="toggle"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mid.x, y: mid.y });
    await waitFor(async () => (await hostEval(`getComputedStyle(document.querySelector('#updateLine [data-update="marquee"]')).animationPlayState`)) === 'paused', '마우스를 올리면 멈춤');
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 600 });
    await waitFor(async () => (await hostEval(`getComputedStyle(document.querySelector('#updateLine [data-update="marquee"]')).animationPlayState`)) === 'running', '마우스를 치우면 다시 흐름');
    // 키보드 포커스가 줄 안에 있어도 멈춘다
    await hostEval(`document.querySelector('#updateLine [data-update="close"]').focus()`);
    assert.equal(await hostEval(`getComputedStyle(document.querySelector('#updateLine [data-update="marquee"]')).animationPlayState`), 'paused', '포커스가 있으면 멈춘다');
    await hostEval(`document.activeElement.blur()`);
    // 움직임을 줄이는 설정이면 흐르지 않고 보통 글처럼 보인다(길면 줄임표)
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const still = await hostEval(`(() => { const t = document.querySelector('#updateLine [data-update="marquee"]'); const b = t.parentElement; return { name: getComputedStyle(t).animationName, display: getComputedStyle(t).display, left: t.getBoundingClientRect().left - b.getBoundingClientRect().left, ellipsis: getComputedStyle(b).textOverflow }; })()`);
    assert.deepEqual(still, { name: 'none', display: 'inline', left: 0, ellipsis: 'ellipsis' }, JSON.stringify(still));
    await shot('5c-움직임줄임');
    await send('Emulation.setEmulatedMedia', { features: [] });
    await hostClick('#updateLine [data-update="toggle"]');
    await waitFor(() => visible('#updateLine [data-site-post="3"]'), '글 목록');
    const link = await hostEval(`(() => { const a = document.querySelector('#updateLine [data-site-post-link="3"]'); return { tag: a.tagName, href: a.href, target: a.target, rel: a.rel, text: a.textContent, kids: a.children.length }; })()`);
    assert.deepEqual(link, { tag: 'A', href: `${siteUrl}/news/3`, target: '_blank', rel: 'noopener noreferrer', text: evil, kids: 0 });
    assert.equal(await hostEval(`document.querySelector('#updateLine [data-site-post="3"] .update-notice-mark')?.textContent ?? null`), 'Notice', '공지에는 공지 표시가 있다');
    assert.equal(await hostEval(`document.querySelector('#updateLine [data-site-post="2"] .update-notice-mark')`), null, '새소식에는 공지 표시가 없다');
    assert.equal(await hostEval(`document.querySelectorAll('#updateLine img').length`), 0);
    assert.equal(await hostEval(`window.__evilPost ?? null`), null);
    assert.deepEqual(await hostEval(`(() => { const a = document.querySelector('#updateLine [data-site-news-page]'); return [a.href, a.target, a.rel, a.textContent]; })()`), [`${siteUrl}/news`, '_blank', 'noopener noreferrer', 'All news']);
    await shot('5b-사이트글');
    await hostClick('#updateLine [data-update="close"]');
    await waitFor(async () => !(await visible('#updateLine')), '닫힘');
    assert.deepEqual(JSON.parse(await hostEval(`localStorage.getItem('aic-site-posts-seen')`)).sort(), [1, 2, 3]);
    await open();
    await sleep(1500);
    assert.equal(await visible('#updateLine'), false, '다시 열어도 보이지 않는다');
  });

  await step('플러그인 창의 목록 아래에 플러그인 더 찾기와 커뮤니티 링크가 있다', async () => {
    await hostClick('#pluginsOpen');
    await waitFor(() => visible('#pluginDialog [data-community]'), '커뮤니티 링크', 10000);
    const links = await hostEval(`[...document.querySelectorAll('#pluginDialog .pl-links a')].map((a) => [a.textContent, a.href, a.target, a.rel])`);
    assert.deepEqual(links, [
      ['Find more plugins', `${siteUrl}/`, '_blank', 'noopener noreferrer'],
      ['Community', 'https://github.com/rawdev/aicommunicator/discussions', '_blank', 'noopener noreferrer'],
    ]);
    await hostEval(`document.querySelector('#pluginDialog .pl-links').scrollIntoView({ block: 'center' })`);
    await shot('6-플러그인창');
  });

  await step('화면에 스크립트 오류가 없다', async () => {
    assert.deepEqual(problems, []);
  });
} catch (e) {
  exitCode = 1;
  console.log(`실패: ${(e as Error).stack ?? e}`);
} finally {
  console.log(`\n${results.length}개 가운데 ${results.filter((r) => r.startsWith('통과')).length}개 통과. 화면 사진: ${shots}`);
  await finish();
}
