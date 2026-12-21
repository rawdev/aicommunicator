// 실제 코어와 실제 브라우저로 화면을 보는 도구. screen.check.mts 가 쓴다.
// 코어는 이 프로세스 안에서 빈 포트로 켜고 데이터는 임시 폴더(또는 AIC_CHECK_OUT)에 둔다. 4320 서버와 저장소의 data/ 는 쓰지 않는다.
// 플러그인은 사이트에서 받은 개인 플러그인과 같게 데이터 폴더의 plugins/ 에 넣어 올린다(origin: installed).
// 장면은 시험과 같은 항구(src/scenes.ts)다. 시험이 메모리 안의 코어에 보낸 조작을 적어 두었다가 AI 의 MCP 도구로 같은 차례로 보낸다.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

process.env.AIC_NO_BROWSER = '1';
process.env.AIC_NO_UPDATE_CHECK = '1';
const { Engine } = await import('../../../packages/core/src/index.ts');
const { startCore } = await import('../../../packages/core/src/start.ts');
const { choose } = await import('../../../tests/e2e/start-helper.ts');

export const PLUGIN = 'rawdev.threejs-storyboard';
export const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(pluginDir, '../..');
export const out = process.env.AIC_CHECK_OUT ?? fs.mkdtempSync(path.join(os.tmpdir(), 'aic-storyboard-'));
fs.mkdirSync(out, { recursive: true });
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export type Any = Record<string, any>; // eslint-disable-line

/** 항구를 만드는 조작들. 코어의 apply 를 지나는 것을 적는다. */
async function harbourSteps(cuts: number) {
  const sent: Any[][] = [];
  const proto = Engine.prototype as unknown as { apply: (ctx: unknown, req: Any) => Promise<Any> };
  const real = proto.apply;
  proto.apply = async function apply(ctx, req) { const r = await real.call(this, ctx, req); if (r.ok) sent.push(req.steps); return r; };
  try {
    const { harbour } = await import('../src/scenes.ts');
    const { ids } = await harbour(0, cuts);
    return { sent, ids: ids as Record<string, string> };
  } finally { proto.apply = real; }
}

export async function openCore(name: string, opts: { cuts?: number; empty?: boolean; prepare?: (home: string) => void; copy?: { sqlite: Uint8Array; title: string; instance: string } } = {}) {
  const work = fs.mkdtempSync(path.join(out, `${name}-`));
  const data = path.join(work, 'data');
  const home = path.join(data, 'plugins', 'plugin-rawdev-threejs-storyboard');
  fs.mkdirSync(home, { recursive: true });
  for (const f of ['manifest.json', 'dist', 'ui']) fs.cpSync(path.join(pluginDir, f), path.join(home, f), { recursive: true });
  if (opts.copy) fs.writeFileSync(path.join(data, 'aic.sqlite'), opts.copy.sqlite);
  opts.prepare?.(home);
  const lines: string[] = [];
  const core = await startCore({ port: 0, data, language: 'en', pluginDirs: [path.join(repo, 'packages'), path.join(data, 'plugins')], log: (l: string) => lines.push(l), error: (l: string) => { lines.push(l); console.error('core:', l); } });
  const url = core.url as string;
  assert.ok(!url.endsWith(':4320'), '4320 은 쓰지 않는다');
  const client = new Client({ name: 'storyboard-check', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${core.keys.ai}` } } }));
  const raw = async (tool: string, args: Any = {}) => (await client.callTool({ name: tool, arguments: args })) as Any;
  const tool = async (tool_: string, args: Any = {}): Promise<Any> => { const r = await raw(tool_, args); if (r.structuredContent) return r.structuredContent; const t = r.content?.find((c: Any) => c.type === 'text')?.text ?? '{}'; try { return JSON.parse(t); } catch { return { text: t }; } };
  const made = opts.copy ? null : await choose(url, core.keys.human, await tool('create_document', { plugin: PLUGIN, title: 'Harbour' }));
  if (made) assert.equal(made.ok, true, JSON.stringify(made));
  const doc = made?.documentId ?? (await tool('list_documents')).documents.find((d: Any) => d.title === opts.copy!.title)?.id;
  assert.ok(doc, 'The copied work is present in the isolated AIC');
  const instance = opts.copy?.instance ?? made!.instance as string;
  let base = made?.revision ?? '';
  let no = 0;
  /** AI 의 조작. */
  const apply = async (steps: Any[], more: Any = {}) => {
    const r = await tool('apply_operation', { document: doc, request_id: `check-${(no += 1)}`, base_revision: base, steps, ...more });
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 600));
    base = r.revision;
    return r;
  };
  /** 사람의 화면이 쓰는 HTTP. */
  const person = async (where: string, body?: Any): Promise<Any> => (await fetch(`${url}/api/documents/${doc}/${where}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${core.keys.human}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })).json();
  /** 사람이 무언가를 하면(여기서는 메모 하나) 그때까지 AI 가 한 것이 공유 작업 기록에 들어간다. */
  const settle = async () => { const r = await person('operations', { requestId: `person-${(no += 1)}`, base: await latest(), steps: [{ op: 'core.memo.add', input: { text: 'Looks good so far' } }] }); assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400)); base = r.revision; };
  /** 사람이 쥔 커서를 놓는다(호스트 위쪽 줄의 [완료]). 화면이 결과물을 더하면 커서가 사람에게 있다. */
  const letGo = async () => { const r = await person('cursor', { action: 'done' }); assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400)); await latest(); };
  const latest = async () => { const r = await tool('read_changes', { document: doc }); if (r.latest ?? r.revision ?? r.base) base = r.latest ?? r.revision ?? r.base; return base; };
  let ids: Record<string, string> = {};
  if (opts.copy) {
    const c = await person(`concept?instance=${instance}`);
    base = c.base;
    if (c.editing?.id !== instance) {
      const switched = await person('switch', { to: instance, base });
      assert.ok(switched.ok || switched.summary === `Already editing ${instance}`, JSON.stringify(switched).slice(0, 400));
    }
    await latest();
  } else if (!opts.empty) {
    const h = await harbourSteps(opts.cuts ?? 12);
    ids = h.ids;
    const got: Record<string, string> = {};
    for (const steps of h.sent) for (const [k, v] of Object.entries((await apply(steps)).ids ?? {})) got[k.replace('$', '')] = v as string;
    assert.deepEqual(got, ids, '실제 코어에서 같은 id 가 나온다');
  }
  const close = async () => { await client.close().catch(() => undefined); await core.close().catch(() => undefined); };
  return { work, url, doc, instance, ids, tool, raw, apply, latest, person, settle, letGo, lines, human: core.keys.human as string, engine: core, close, setBase: (b: string) => { base = b; } };
}
export type Core = Awaited<ReturnType<typeof openCore>>;

const EDGE = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find((p) => fs.existsSync(p as string)) as string;

/** PNG 를 RGBA 로 읽는다. 브라우저의 사진은 RGB, 코어와 ffmpeg 의 그림은 RGB 나 RGBA 다(8비트, interlace 없음). */
export function readPng(png: Buffer): { width: number; height: number; data: Buffer } {
  let [width, height, channels] = [0, 0, 4];
  const idat: Buffer[] = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
    const type = png.toString('latin1', at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + png.readUInt32BE(at));
    if (type === 'IHDR') { [width, height] = [body.readUInt32BE(0), body.readUInt32BE(4)]; assert.ok(body[8] === 8 && (body[9] === 2 || body[9] === 6) && body[12] === 0, '읽지 못하는 PNG'); channels = body[9] === 2 ? 3 : 4; } else if (type === 'IDAT') idat.push(body);
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const line = Buffer.alloc(stride);
  const data = Buffer.alloc(width * height * 4, 255);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const corner = [0, 0, 0, 0];
    for (let i = 0; i < stride; i += 1) {
      const [left, up, diagonal] = [i >= channels ? line[i - channels] : 0, line[i], corner[i % channels]];
      corner[i % channels] = up;
      const guess = left + up - diagonal;
      const [a, b, c] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - diagonal)];
      line[i] = raw[y * (stride + 1) + 1 + i] + [0, left, up, (left + up) >> 1, a <= b && a <= c ? left : b <= c ? up : diagonal][filter];
    }
    for (let x = 0; x < width; x += 1) line.copy(data, (y * width + x) * 4, x * channels, (x + 1) * channels);
  }
  return { width, height, data };
}

/** 브라우저를 새 프로필로 켜고 작업의 화면을 연다. flags 로 그래픽을 끌 수 있다. */
export async function openBrowser(core: { work: string } & Partial<Core>, opts: { flags?: string[]; width?: number; height?: number } = {}) {
  assert.ok(EDGE, 'Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다');
  const profile = fs.mkdtempSync(path.join(core.work, 'profile-'));
  const browser: ChildProcess = spawn(EDGE, ['--headless=new', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, '--remote-debugging-port=0', ...(opts.flags ?? []), 'about:blank'], { stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 200 && !fs.existsSync(portFile); i += 1) await sleep(100);
  await sleep(100);
  const debug = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]);
  let page: Any | undefined;
  for (let i = 0; i < 100 && !page; i += 1) { try { page = ((await (await fetch(`http://127.0.0.1:${debug}/json`)).json()) as Any[]).find((t) => t.type === 'page'); } catch { /* 아직 켜지는 중이다 */ } if (!page) await sleep(100); }
  const ws = new WebSocket(page!.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r as () => void; });
  let seq = 0;
  const waits = new Map<number, (m: Any) => void>();
  const sessions = new Set<string>();
  const problems: string[] = [];
  const logs: string[] = [];
  /** openFile 로 연 페이지가 부른 주소들. */
  const requests: string[] = [];
  const send = (method: string, params: Any = {}, sessionId?: string, ms = 60000) => new Promise<Any>((resolve, reject) => {
    const i = (seq += 1);
    const timer = setTimeout(() => { waits.delete(i); reject(new Error(`${method}: no answer`)); }, ms);
    waits.set(i, (m) => { clearTimeout(timer); if (m.error) reject(new Error(`${method}: ${m.error.message}`)); else resolve(m.result); });
    ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id) { waits.get(m.id)?.(m); waits.delete(m.id); return; }
    if (m.method === 'Target.attachedToTarget') {
      const s = m.params.sessionId as string;
      sessions.add(s);
      for (const x of ['Runtime.enable', 'Log.enable', 'Page.enable']) send(x, {}, s).catch(() => undefined);
      send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false }, s).catch(() => undefined);
    }
    if (m.method === 'Target.detachedFromTarget') sessions.delete(m.params.sessionId);
    if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request.url);
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled') { const t = (m.params.args as Any[]).map((a) => a.value ?? a.description).join(' '); logs.push(`${m.params.type}: ${t}`); if (m.params.type === 'error' || m.params.type === 'warning') problems.push(`${m.params.type}: ${t}`); }
    if (m.method === 'Log.entryAdded' && ['error', 'warning'].includes(m.params.entry.level) && !/favicon/.test(m.params.entry.url ?? '')) problems.push(`${m.params.entry.level}: ${m.params.entry.text}${m.params.entry.url ? ` (${m.params.entry.url})` : ''}`);
  };
  for (const x of ['Runtime.enable', 'Page.enable', 'Log.enable']) await send(x);
  await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });

  const waitFor = async <T,>(fn: () => Promise<T> | T, what: string, ms = 15000): Promise<T> => {
    const end = Date.now() + ms;
    let last: Error | undefined;
    while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) { last = e as Error; } await sleep(40); }
    throw new Error(`기다리다 끝남: ${what}${last ? ` (${last.message})` : ''}`);
  };
  const evaluate = async (expression: string, contextId?: number, sessionId?: string) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, ...(contextId ? { contextId } : {}) }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const main = (expression: string) => evaluate(expression);
  let found: { id: string; session?: string; world: number } | null = null;
  let plain = false;
  /** 플러그인 화면 안에서(따로 떨어진 실행 환경에서) 읽는다. 화면이 다시 열리면 다시 찾는다. */
  const frame = async (expression: string): Promise<any> => { // eslint-disable-line
    if (plain) return main(expression);
    for (let again = 0; again < 2; again += 1) {
      if (!found) {
        for (const s of [undefined, ...sessions]) {
          let tree: Any;
          try { tree = await send('Page.getFrameTree', {}, s, 5000); } catch { continue; }
          const all: Any[] = [];
          const walk = (n: Any) => { all.push(n.frame); for (const c of n.childFrames ?? []) walk(c); };
          walk(tree.frameTree);
          const f = all.find((x) => x.url.includes(`/plugin/${PLUGIN}/ui/`));
          if (!f) continue;
          try { found = { id: f.id, session: s, world: (await send('Page.createIsolatedWorld', { frameId: f.id, worldName: 'check' }, s)).executionContextId }; break; } catch { /* 다른 자리에서 찾는다 */ }
        }
      }
      if (!found) break;
      try { return await evaluate(expression, found.world, found.session); } catch (e) { if (!/Cannot find|No frame|not found|no answer|destroyed|navigated/i.test((e as Error).message)) throw e; found = null; }
    }
    throw new Error('플러그인 화면을 찾지 못했다');
  };
  const size = (width: number, height: number, scale = 1) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
  await size(opts.width ?? 1500, opts.height ?? 1000);

  const open = async () => {
    found = null;
    const href = `${core.url}/#key=${core.human}`;
    await send('Page.navigate', { url: href });
    await waitFor(() => main(`document.readyState === 'complete'`), '호스트');
    await main(`(sessionStorage.setItem('aic-document', ${JSON.stringify(core.doc)}), true)`);
    await send('Page.navigate', { url: `${core.url}/` });
    await send('Page.navigate', { url: href });
    await waitFor(() => main(`(document.getElementById('view')?.getAttribute('src') ?? '').includes('/plugin/')`), '플러그인 화면', 20000);
    // 화면이 호스트에 보내는 부름을 적어 둔다(setPick 의 내용을 본다)
    await main(`(() => { if (window.__sent) return true; window.__sent = []; addEventListener('message', (e) => { const d = e.data; if (d && d.aic === 1 && d.method) window.__sent.push({ at: performance.now(), method: d.method, params: d.method === 'addFile' ? { name: d.params.name } : JSON.parse(JSON.stringify(d.params ?? null)) }); }); return true; })()`);
    await waitFor(() => frame(`Boolean(document.getElementById('scene').dataset.base)`), '첫 그림', 30000);
  };
  /** 저장한 HTML 파일을 사람이 여는 것처럼 file:// 로 연다. 코어와 상관없이 열린다. 그 뒤로 frame, press, click 은 이 페이지의 것이다. */
  const openFile = async (file: string) => {
    plain = true;
    await send('Network.enable');
    requests.length = 0;
    await send('Page.navigate', { url: pathToFileURL(file).href });
    await waitFor(() => main(`document.readyState === 'complete' && location.protocol === 'file:'`), '파일');
    await sleep(500);
  };
  /**
   * 호스트의 다른 칸을 가리고 플러그인 화면만 창 가득 본다. 사진은 늘 창 전체를 찍고 잘라 쓴다. clip 을 주어 찍으면 브라우저가 창의 크기를 잠깐 바꾸어,
   * 그 앞뒤로 보낸 마우스의 움직임이 화면에 닿지 않을 때가 있다.
   */
  const alone = async (w: number, h: number) => {
    await size(w, h);
    await main(`(() => { const f = document.getElementById('view'); Object.assign(f.style, { position: 'fixed', left: '0', top: '0', width: '${w}px', height: '${h}px', zIndex: '99999', border: '0', maxWidth: 'none', maxHeight: 'none' }); return true; })()`);
    await sleep(250);
  };
  const at = async () => main(`(() => { const b = document.getElementById('view')?.getBoundingClientRect(); return { x: b?.left ?? 0, y: b?.top ?? 0 }; })()`);
  const pointer = (type: string, p: { x: number; y: number }, more: Any = {}) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' || type === 'mouseMoved' ? 0 : 1, clickCount: 1, ...more });
  const move = (p: { x: number; y: number }, more: Any = {}) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, buttons: 0, ...more });
  /** 플러그인 화면 안의 점을 누른다. modifiers: Alt 1, Ctrl 2, Meta 4, Shift 8. */
  const click = async (p: { x: number; y: number }, modifiers = 0) => { const o = await at(); const q = { x: p.x + o.x, y: p.y + o.y }; await move(q, { modifiers }); await pointer('mousePressed', q, { modifiers }); await pointer('mouseReleased', q, { modifiers }); await sleep(120); };
  const drag = async (p: { x: number; y: number }, q: { x: number; y: number }, more: Any = {}) => {
    const o = await at();
    const go = (n: number) => ({ x: o.x + p.x + (q.x - p.x) * n, y: o.y + p.y + (q.y - p.y) * n });
    const held = more.button === 'right' ? 2 : 1;
    await move(go(0));
    await pointer('mousePressed', go(0), { ...more, buttons: held });
    for (let i = 1; i <= 8; i += 1) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...go(i / 8), button: more.button ?? 'left', buttons: held, modifiers: more.modifiers ?? 0 }); await sleep(12); }
    await pointer('mouseReleased', go(1), more);
    await sleep(150);
  };
  const wheel = async (p: { x: number; y: number }, deltaY: number) => { const o = await at(); await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p.x + o.x, y: p.y + o.y, deltaX: 0, deltaY }); await sleep(200); };
  const key = async (k: string, code: string, modifiers = 0) => { const text = k.length === 1 && !modifiers ? k : undefined; const vk = ({ Escape: 27, Enter: 13, ArrowLeft: 37, ArrowRight: 39, ' ': 32 } as Record<string, number>)[k] ?? k.toUpperCase().charCodeAt(0); for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code, text: type === 'keyDown' ? text : undefined, modifiers, windowsVirtualKeyCode: vk }); await sleep(120); };
  /** 화면 안의 요소의 가운데. */
  const middle = (selector: string) => waitFor(() => frame(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n) return null; n.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const r = n.getBoundingClientRect(); return r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`), selector);
  const press = async (selector: string, modifiers = 0) => click(await middle(selector), modifiers);
  const shoot = async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
  const photo = async (file: string) => fs.writeFileSync(path.join(out, file), await shoot());
  /** 창의 한 칸의 픽셀(RGBA). */
  const pixels = async (box: { x: number; y: number; w: number; h: number }) => {
    const all = readPng(await shoot());
    const [x, y, width, height] = [box.x, box.y, box.w, box.h].map(Math.round);
    const data = Buffer.alloc(width * height * 4);
    for (let i = 0; i < height; i += 1) all.data.copy(data, i * width * 4, ((y + i) * all.width + x) * 4, ((y + i) * all.width + x + width) * 4);
    return { width, height, data };
  };
  const calls = async (method: string) => (await main(`window.__sent.filter((x) => x.method === ${JSON.stringify(method)})`)) as Any[];
  const close = async () => { await Promise.race([send('Browser.close').catch(() => undefined), sleep(2000)]); browser.kill(); ws.close(); };
  return { send, main, frame, size, open, openFile, requests, alone, click, move, drag, wheel, key, press, middle, photo, pixels, calls, waitFor, problems, logs, close, at };
}
export type Browser = Awaited<ReturnType<typeof openBrowser>>;
