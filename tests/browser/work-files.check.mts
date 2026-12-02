// 작업 파일의 호스트 부름을 실제 브라우저로 본다(rawdev 2026-11-25 "2번으로 하자", "뺄때 삭제를 물어봐"). npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/work-files.check.mts
// 시작 틀로 만든 시험용 플러그인의 화면에 버튼 둘을 붙인다. [PICK] 은 pickFile 로 파일을 고르고(호스트가 연 파일 고르는 창에는 CDP 의
// Page.setInterceptFileChooserDialog 와 DOM.setFileInputFiles 로 답한다) readFile 의 그림을 <img> 로 보인 뒤, 본 것을 줄로 적고 파일 id 를
// 쓰는 줄을 더한다. [DROP] 은 그 줄을 지운다. 큰 파일(10MB 초과)을 고르므로 호스트가 올리기 전에 묻는 창이 나오고, 줄을 지우면 위쪽 띠가
// 원본을 지울지 묻고, [지우기] 는 되돌릴 수 없다고 한 번 더 묻는다. [ADD] 는 addFile(rawdev 2026-11-29)로 화면이 가진 바이트(Blob,
// ArrayBuffer, 앞이 잘린 Uint8Array, File)를 더하고 받은 id 로 readFile 한 뒤 본 것을 줄로 적는다. [DOWN] 은 downloadFile(rawdev 2026-12-01)로
// 줄이 가리키는 큰 파일을 내려받고(CDP 의 setDownloadBehavior 로 임시 폴더에 받는다) 가리키지 않는 파일의 거절을 줄로 적는다. 읽기만 하는
// 화면(AI 가 커서를 쥔 주 화면, 오른쪽 보기)은 올라올 때 readFile, pickFile, addFile, downloadFile 을 해 보고 그 결과를 자기 주소의 # 뒤에 적는다. 화면의 클릭은 CDP 의 마우스 입력으로 한다(파일 고르는 창은 사람의 누름이
// 있어야 열린다). Edge 나 Chrome 이 필요하다. 다른 곳에 있으면 AIC_BROWSER 에 경로를 적는다. 조종 포트는 AIC_DEBUG_PORT(기본 4392)다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { newPlugin } from '../../packages/cli/src/plugins.ts';
import { startCore } from '../../packages/core/src/start.ts';
import { choose } from '../e2e/start-helper.ts';
import { encodePng } from '../fixtures/image-encode.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEBUG = Number(process.env.AIC_DEBUG_PORT ?? 4392);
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-files-check-'));
const data = path.join(tmp, 'data');
const pluginsDir = path.join(tmp, 'plugins');
fs.mkdirSync(pluginsDir, { recursive: true });
const downloads = path.join(tmp, 'downloads');
// 큰 그림 하나(10MB 를 넘는다). 가장 긴 변이 1800px 이라 화면에는 1024px 로 줄인 그림이 간다
const bigPng = path.join(tmp, '큰 사진.png');
fs.writeFileSync(bigPng, encodePng(1800, 1800, { color: [20, 120, 220, 255], noise: true, level: 0 }));
assert.ok(fs.statSync(bigPng).size > 10 * 1024 * 1024);

const SCREEN = `
<script>
(() => {
  const at = (top, label, id) => {
    const b = document.createElement('button');
    b.id = id;
    b.textContent = label;
    b.style.cssText = 'position:fixed;left:0;top:' + top + 'px;width:200px;height:60px;z-index:99999';
    document.body.append(b);
    return b;
  };
  const shown = document.createElement('img');
  shown.id = 'aicShown';
  shown.style.cssText = 'position:fixed;left:220px;top:0;width:180px;height:180px';
  document.body.append(shown);
  let picked = null;
  at(0, 'PICK', 'aicPick').addEventListener('click', async () => {
    const caps = await call('capabilities', {});
    if (!caps.files) return send([{ op: 'item.add', input: { title: 'no files capability' } }]);
    const r = await call('pickFile', { accept: ['image'] });
    if (!r.ok) return send([{ op: 'item.add', input: { title: 'pick failed ' + JSON.stringify(r) } }]);
    picked = r.file;
    const f = await call('readFile', { file: r.file.id });
    shown.onload = () =>
      send([
        { op: 'item.add', input: { title: 'shown ' + r.file.id + ' ' + r.file.kind + ' ' + f.width + 'x' + f.height + ' natural ' + shown.naturalWidth + ' large=' + r.file.large + ' reduced=' + f.reduced } },
        { op: 'item.add', input: { title: r.file.id } },
      ]);
    shown.src = f.dataUrl;
  });
  at(70, 'DROP', 'aicDrop').addEventListener('click', async () => {
    const items = (concept.withOthers || concept.body).items;
    const ref = items.find((i) => /^file-[0-9]+$/.test(i.title));
    if (ref) await send([{ op: 'item.remove', input: { item: ref.id } }]);
  });
  // addFile: 화면이 이미 가진 바이트를 더한다. 모양마다 다른 그림이라 같은 파일로 합쳐지지 않는다
  const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  at(140, 'ADD', 'aicAdd').addEventListener('click', async () => {
    const out = [];
    try {
      const caps = await call('capabilities', {});
      const a = await call('addFile', { name: 'blob.png', data: new Blob([bytes('${encodePng(16, 12, { color: [200, 30, 30, 255] }).toString('base64')}')], { type: 'image/png' }) });
      const b = await call('addFile', { data: bytes('${encodePng(9, 7, { color: [30, 200, 30, 255] }).toString('base64')}').buffer });
      // 앞뒤에 다른 바이트가 있는 버퍼의 가운데만 가리키는 view. 호스트가 view 의 구간만 올려야 그림으로 읽힌다
      const c0 = bytes('${encodePng(5, 5, { color: [30, 30, 200, 255] }).toString('base64')}');
      const padded = new Uint8Array(c0.length + 6).fill(7);
      padded.set(c0, 3);
      const c = await call('addFile', { data: padded.subarray(3, 3 + c0.length) });
      const d = await call('addFile', { data: new File([bytes('${encodePng(3, 4, { color: [90, 90, 90, 255] }).toString('base64')}')], 'named.png') });
      const ra = await call('readFile', { file: a.file.id });
      const rb = await call('readFile', { file: b.file.id });
      let bad = 'answered';
      try {
        await call('addFile', { data: 'not bytes' });
      } catch (e) {
        bad = 'refused';
      }
      // b 와 c 의 이름은 호스트가 보낸 이름(file)을 점검이 요청 주소에서 본다. 코어는 확장자가 없는 이름을 output 으로 바꿔 적기 때문이다
      out.push('added', caps.files.addFile, a.file.id, a.file.fileName, a.file.kind, a.file.width + 'x' + a.file.height, ra.ok, !!ra.dataUrl, b.file.id, b.file.kind, rb.width, c.file.id, c.file.kind, c.file.width + 'x' + c.file.height, d.file.id, d.file.fileName, bad);
    } catch (e) {
      out.push('add failed', e.message);
    }
    send([{ op: 'item.add', input: { title: out.join(' ') } }]);
  });
  // downloadFile(rawdev 2026-12-01): 줄이 가리키는 파일(큰 파일)을 이름을 주어 내려받고, 아무 줄도 가리키지 않는 파일(file-2)은 거절을 받는다
  at(210, 'DOWN', 'aicDown').addEventListener('click', async () => {
    const out = [];
    try {
      const caps = await call('capabilities', {});
      const items = (concept.withOthers || concept.body).items;
      const ref = items.find((i) => /^file-[0-9]+$/.test(i.title));
      const d = await call('downloadFile', { file: ref.title, fileName: '../내려받은 사진.PNG' });
      const no = await call('downloadFile', { file: 'file-2' });
      out.push('down', caps.files.download, d.ok, d.fileName, d.bytes, d.mediaType, no.ok, no.error);
    } catch (e) {
      out.push('down failed', e.message);
    }
    send([{ op: 'item.add', input: { title: out.join(' ') } }]);
  });
  // 읽기만 하는 화면(AI 가 커서를 쥔 주 화면, 오른쪽 보기)이면 올라올 때 한 번 파일을 읽어 보고 그 결과를 자기 주소의 # 뒤에 적는다.
  // 점검은 틀의 주소로 읽는다(sandbox 틀 안의 글은 호스트 화면에서 읽지 못한다)
  (async () => {
    for (let i = 0; i < 100 && !concept; i += 1) await new Promise((r) => setTimeout(r, 100));
    const caps = await call('capabilities', {});
    if (caps.edit !== false) return;
    const items = concept ? (concept.withOthers || concept.body).items : [];
    const id = (items.find((i) => /^file-[0-9]+$/.test(i.title)) || { title: 'file-1' }).title;
    const f = await call('readFile', { file: id });
    let pick = 'answered';
    try {
      await call('pickFile', {});
    } catch (e) {
      pick = 'refused';
    }
    let add = 'answered';
    try {
      await call('addFile', { data: new Uint8Array([1, 2, 3]) });
    } catch (e) {
      add = 'refused';
    }
    // 내려받기는 읽기만 하는 화면에서도 답한다. 아무 줄도 가리키지 않는 file-2 라 내려받지 않고 거절을 받는다
    const down = await call('downloadFile', { file: 'file-2' });
    const where = caps.selection === false ? 'view' : 'main';
    location.hash = 'ro=' + [where, !!caps.files, f.ok, f.kind, !!f.dataUrl, f.width, pick, add, !!(caps.files && caps.files.addFile), !!(caps.files && caps.files.download), down.ok + '/' + down.error].join(',');
  })();
})();
</script>
`;
const dir = path.join(pluginsDir, 'plugin-files');
newPlugin(path.join(root, 'packages/cli/template/plugin'), 'rawdev.files', dir, { title: 'files' });
const ui = path.join(dir, 'ui', 'index.html');
fs.writeFileSync(ui, fs.readFileSync(ui, 'utf8').replace('</body>', `${SCREEN}</body>`));

// ---- 코어, AI 연결, 작업 ----
const coreLines: string[] = [];
const core = await startCore({ port: 0, data, language: 'ko', pluginDirs: [pluginsDir], log: (l) => coreLines.push(l), error: (l) => coreLines.push(l) });
const U = core.url;
const ai = new Client({ name: 'files-check', version: '1' });
await ai.connect(new StreamableHTTPClientTransport(new URL(`${U}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${core.keys.ai}` } } }));
const tool = async (name: string, args: Record<string, unknown>) => {
  const r = (await ai.callTool({ name, arguments: args })) as { content?: Array<{ text?: string }> };
  const text = r.content?.[0]?.text ?? '';
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { text };
  }
};
const made = await choose(U, core.keys.human, await tool('create_document', { plugin: 'rawdev.files', title: '파일 점검' }));
assert.equal(made.ok, true, JSON.stringify(made));
const doc = made.documentId;
const human = async (p: string) => (await fetch(`${U}${p}`, { headers: { authorization: `Bearer ${core.keys.human}` } })).json() as Promise<Record<string, unknown>>;
const conceptText = async () => JSON.stringify(await human(`/api/documents/${encodeURIComponent(doc)}/concept`));

// ---- 브라우저 ----
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, '--window-size=1300,900', 'about:blank'], { stdio: 'ignore' });
let ws: WebSocket | null = null;
let id = 0;
const waiting = new Map<number, (m: { error?: { message: string }; result?: unknown }) => void>();
const chooserOpened: Array<{ backendNodeId: number; mode: string }> = [];
/** 호스트가 작업의 파일을 올린 요청의 주소(POST .../files?name=). */
const uploads: string[] = [];
function send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    const i = ++id;
    waiting.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result as T)));
    ws!.send(JSON.stringify({ id: i, method, params }));
  });
}
async function waitFor<T>(fn: () => Promise<T> | T, what: string, ms = 20000): Promise<T> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(100);
  }
  throw new Error(`기다리다 끝남: ${what}${last ? ` (${(last as Error).message})` : ''}`);
}
const hostEval = async <T>(expression: string): Promise<T> => {
  const r = await send<{ result: { value: T }; exceptionDetails?: { text: string } }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result.value;
};
/** 플러그인 틀 안의 (x, y) 를 마우스로 누른다. 틀의 위치는 호스트 화면에서 읽는다. */
const clickInFrame = async (x: number, y: number) => {
  const rect = await hostEval<{ x: number; y: number }>(`(() => { const r = document.getElementById('view').getBoundingClientRect(); return { x: r.x, y: r.y }; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: rect.x + x, y: rect.y + y, button: 'left', clickCount: 1 });
};
/** 호스트 화면 아래 틀들과 브라우저가 따로 둔 틀의 주소. 읽기만 하는 화면의 점검 결과(#ro=...)를 여기서 읽는다. */
const frameUrls = async (): Promise<string[]> => {
  type Node = { frame: { url: string; urlFragment?: string }; childFrames?: Node[] };
  const t = await send<{ frameTree: Node }>('Page.getFrameTree');
  const out: string[] = [];
  const walk = (n: Node) => {
    out.push(`${n.frame.url}${n.frame.urlFragment ?? ''}`);
    for (const c of n.childFrames ?? []) walk(c);
  };
  walk(t.frameTree);
  const targets = await send<{ targetInfos: Array<{ url: string }> }>('Target.getTargets');
  return [...out, ...targets.targetInfos.map((x) => x.url)];
};
const readOnlyResult = (where: string) => waitFor(async () => (await frameUrls()).map((u) => /#ro=(.*)$/.exec(u)?.[1]).find((r) => r?.startsWith(`${where},`)), `${where} 화면의 #ro= 결과`, 30000);
const dialogText = () => hostEval<string | null>(`(() => { const d = document.getElementById('dialog'); return d.hidden ? null : document.getElementById('dialogText').textContent + ' [' + document.getElementById('dialogOk').textContent + '/' + document.getElementById('dialogCancel').textContent + ']'; })()`);

let exitCode = 0;
const results: string[] = [];
async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    results.push(`통과  ${name}`);
  } catch (e) {
    exitCode = 1;
    results.push(`실패  ${name}: ${(e as Error).message}`);
  }
  console.log(results.at(-1));
}

try {
  const list = await waitFor(async () => {
    const t = (await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>;
    return t.find((x) => x.type === 'page') ? t : null;
  }, '브라우저');
  ws = new WebSocket(list.find((t) => t.type === 'page')!.webSocketDebuggerUrl);
  await new Promise((r) => {
    ws!.onopen = r;
  });
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data)) as { id?: number; method?: string; params?: { backendNodeId: number; mode: string; request?: { url: string; method: string } } };
    if (m.id && waiting.has(m.id)) {
      waiting.get(m.id)!(m as never);
      waiting.delete(m.id);
    } else if (m.method === 'Page.fileChooserOpened' && m.params) chooserOpened.push(m.params);
    else if (m.method === 'Network.requestWillBeSent' && m.params?.request?.method === 'POST' && /\/files\?name=/.test(m.params.request.url)) uploads.push(m.params.request.url);
  };
  await send('Page.enable');
  await send('Network.enable');
  await send('Runtime.enable');
  await send('DOM.enable');
  await send('Page.setInterceptFileChooserDialog', { enabled: true });
  // downloadFile 로 받은 파일은 임시 폴더에 내려받는다. 브라우저 쪽 조종이 받지 않으면 옛 Page 쪽으로 정한다
  fs.mkdirSync(downloads, { recursive: true });
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads }).catch(() => send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads }));

  const hostUrl = `${U}/#key=${core.keys.human}`;
  await send('Page.navigate', { url: hostUrl });
  await waitFor(() => hostEval<boolean>(`document.readyState === 'complete'`), '호스트 화면');
  await hostEval(`(sessionStorage.setItem('aic-document', ${JSON.stringify(doc)}), true)`);
  await send('Page.navigate', { url: `${U}/` });
  await send('Page.navigate', { url: hostUrl });
  await waitFor(() => hostEval<boolean>(`(document.getElementById('view')?.getAttribute('src') ?? '').includes('/plugin/')`), '플러그인 화면이 올라옴', 20000);
  await sleep(1500);

  await step('pickFile: 화면의 누름으로 호스트가 파일 고르는 창을 열고, 큰 파일이면 올리기 전에 한 줄로 묻는다', async () => {
    await clickInFrame(100, 30);
    const opened = await waitFor(() => chooserOpened[0], '파일 고르는 창');
    assert.equal(opened.mode, 'selectSingle');
    await send('DOM.setFileInputFiles', { files: [bigPng], backendNodeId: opened.backendNodeId });
    const text = await waitFor(dialogText, '큰 파일을 묻는 창');
    console.log(`      묻는 창: ${text}`);
    assert.match(text, /큰 사진\.png 은 \d+\.\d MB 인 큰 파일입니다/);
    assert.match(text, /변경 기록에는 넣지 않습니다/);
    assert.match(text, /\[올리기\/취소\]$/);
    await hostEval(`(document.getElementById('dialogOk').click(), true)`);
  });

  await step('readFile: 화면이 줄인 그림(1024px)을 원본 크기(1800x1800)로 받아 보이고, 파일 id 를 쓰는 줄을 더한다', async () => {
    const text = await waitFor(async () => {
      const t = await conceptText();
      return t.includes('shown file-1') ? t : null;
    }, '"shown" 줄', 40000);
    const line = /shown file-1 [^"]*/.exec(text)![0];
    console.log(`      ${line}`);
    assert.equal(line, 'shown file-1 image 1800x1800 natural 1024 large=true reduced=image');
    const files = (await human(`/api/documents/${encodeURIComponent(doc)}/files`)).files as Array<{ inUse: boolean; ask: boolean }>;
    assert.deepEqual([files[0].inUse, files[0].ask], [true, false]);
    assert.equal(await hostEval<boolean>(`document.getElementById('fileBand').hidden`), true, '쓰이는 동안 띠는 숨어 있다');
  });

  await step('addFile: 화면이 가진 Blob(이름을 줌), ArrayBuffer(이름 없음), 앞이 잘린 Uint8Array, File 을 더하고 받은 id 로 readFile 한다. 바이트가 아닌 data 는 거절한다', async () => {
    await clickInFrame(100, 170);
    const text = await waitFor(async () => {
      const t = await conceptText();
      return t.includes('added ') || t.includes('add failed') ? t : null;
    }, '"added" 줄', 30000);
    const line = /add(?:ed| failed) [^"]*/.exec(text)![0];
    console.log(`      ${line}`);
    assert.equal(line, 'added true file-2 blob.png image 16x12 true true file-3 image 9 file-4 image 5x5 file-5 named.png refused');
    // 호스트가 보낸 이름: params.name, 없으면 File 의 이름, 없으면 file
    const names = uploads.map((u) => new URL(u).searchParams.get('name'));
    console.log(`      올린 이름: ${names.join(', ')}`);
    assert.deepEqual(names.slice(-4), ['blob.png', 'file', 'file', 'named.png']);
    const files = (await human(`/api/documents/${encodeURIComponent(doc)}/files`)).files as Array<{ id: string; kind: string; large: boolean }>;
    assert.deepEqual(files.map((f) => [f.id, f.kind, f.large]), [['file-1', 'image', true], ['file-2', 'image', false], ['file-3', 'image', false], ['file-4', 'image', false], ['file-5', 'image', false]]);
  });

  await step('downloadFile: 줄이 가리키는 큰 파일을 코어가 정리한 이름으로 원본 그대로 내려받고, 가리키지 않는 파일은 거절한다. 출력 기록에는 남지 않는다', async () => {
    await clickInFrame(100, 240);
    const text = await waitFor(async () => {
      const t = await conceptText();
      return t.includes('down ') || t.includes('down failed') ? t : null;
    }, '"down" 줄', 60000);
    const line = /down(?: failed)? [^"]*/.exec(text)![0];
    console.log(`      ${line}`);
    const size = fs.statSync(bigPng).size;
    assert.equal(line, `down true true 내려받은 사진.png ${size} image/png false PERMISSION_DENIED`);
    const saved = path.join(downloads, '내려받은 사진.png');
    await waitFor(() => fs.existsSync(saved) && fs.statSync(saved).size === size && !fs.readdirSync(downloads).some((f) => f.endsWith('.crdownload')), '내려받은 파일', 30000);
    console.log(`      내려받은 파일: ${fs.readdirSync(downloads).join(', ')}`);
    assert.ok(fs.readFileSync(saved).equals(fs.readFileSync(bigPng)), '원본과 바이트가 같다');
    assert.deepEqual(fs.readdirSync(downloads), ['내려받은 사진.png'], '거절한 파일은 내려받지 않는다');
    console.log(`      상태 줄: ${await hostEval<string>(`document.getElementById('status').textContent`)}`);
    assert.deepEqual((await human(`/api/documents/${encodeURIComponent(doc)}/outputs`)).outputs, []);
  });

  const latest = async () => (await human(`/api/documents/${encodeURIComponent(doc)}/waiting`)).latest as string;
  const takeCursor = () => fetch(`${U}/api/documents/${encodeURIComponent(doc)}/cursor`, { method: 'POST', headers: { authorization: `Bearer ${core.keys.human}`, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'take' }) });

  await step('AI 가 커서를 쥔 동안에도 주 화면이 capabilities().files 를 받고 readFile 로 그림을 읽는다. pickFile 과 addFile 은 거절하고, downloadFile 은 답한다(가리키지 않는 파일이라 거절)', async () => {
    const r = await tool('apply_operation', { document: doc, request_id: 'ai-cursor-1', base_revision: await latest(), steps: [{ op: 'item.add', input: { title: 'AI 가 더함' } }] });
    assert.equal(r.ok, true, JSON.stringify(r));
    const result = await readOnlyResult('main');
    console.log(`      주 화면(AI 커서): ${result}`);
    assert.equal(result, 'main,true,true,image,true,1800,refused,refused,true,true,false/PERMISSION_DENIED');
    assert.equal((await takeCursor()).status, 200);
  });

  await step('오른쪽 보기도 capabilities().files 를 받고 readFile 로 그림을 읽는다. pickFile 과 addFile 은 거절하고 files.addFile 이 없다. files.download 는 있고 downloadFile 은 답한다', async () => {
    const added = await tool('add_instance', { document: doc, request_id: 'ai-add-1', base_revision: await latest(), package: 'rawdev.files', title: '둘째' });
    assert.equal(added.ok, true, JSON.stringify(added));
    await takeCursor();
    await waitFor(() => hostEval<boolean>(`typeof openView === 'function'`), 'openView');
    await hostEval(`(openView('p2'), true)`);
    const result = await readOnlyResult('view');
    console.log(`      보기: ${result}`);
    assert.equal(result, 'view,true,true,image,true,1800,refused,refused,false,true,false/PERMISSION_DENIED');
    // 주 화면이 다시 고칠 수 있게 될 때까지 기다린다(뒤의 [DROP] 이 조작을 보낸다)
    await sleep(2000);
  });

  await step('쓰이지 않게 되면 위쪽 띠가 묻고, [지우기] 는 되돌릴 수 없다고 한 번 더 묻은 뒤 원본만 지운다', async () => {
    await clickInFrame(100, 100);
    const band = await waitFor(() => hostEval<string | null>(`(() => { const b = document.getElementById('fileBand'); return b.hidden ? null : b.textContent; })()`), '띠', 20000);
    console.log(`      띠: ${band}`);
    assert.match(band, /큰 파일 큰 사진\.png\(\d+\.\d MB\)을 이제 작업에서 쓰지 않습니다\. 원본을 완전히 지울까요, 남길까요\?지우기남기기$/);
    await hostEval(`(document.querySelector('[data-file-band-remove]').click(), true)`);
    const text = await waitFor(dialogText, '지우기를 묻는 창');
    console.log(`      묻는 창: ${text}`);
    assert.match(text, /원본을 완전히 지웁니다\. 지운 원본은 되돌리기로도 되살릴 수 없습니다\. 줄인 그림은 남습니다\. \[완전히 지우기\/취소\]$/);
    await hostEval(`(document.getElementById('dialogOk').click(), true)`);
    await waitFor(() => hostEval<boolean>(`document.getElementById('fileBand').hidden`), '띠가 닫힘');
    const files = (await human(`/api/documents/${encodeURIComponent(doc)}/files`)).files as Array<{ original: boolean; reduced: string }>;
    assert.deepEqual([files[0].original, files[0].reduced], [false, 'image']);
    console.log(`      상태 줄: ${await hostEval<string>(`document.getElementById('status').textContent`)}`);
  });

  await send('Page.captureScreenshot', { format: 'png' }).then((r) => {
    const shot = path.join(process.env.AIC_SHOT_DIR ?? os.tmpdir(), 'aic-work-files-check.png');
    fs.writeFileSync(shot, Buffer.from((r as { data: string }).data, 'base64'));
    console.log(`화면: ${shot}`);
  });
} catch (e) {
  exitCode = 1;
  console.log(`중단: ${(e as Error).message}`);
} finally {
  console.log(`\n${results.filter((r) => r.startsWith('통과')).length} 통과, ${results.filter((r) => r.startsWith('실패')).length} 실패`);
  if (ws) await Promise.race([send('Browser.close').catch(() => undefined), sleep(1500)]);
  browser.kill();
  await ai.close().catch(() => undefined);
  await core.close().catch(() => undefined);
  setTimeout(() => {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      // 브라우저가 파일을 놓기 전이면 임시 폴더는 남는다
    }
    process.exit(exitCode);
  }, 500);
}
