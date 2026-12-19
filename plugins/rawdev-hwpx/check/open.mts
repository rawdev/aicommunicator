// A real core and a real browser for looking at the screen. screen.check.mts uses it. Adapted from the check of
// rawdev.score: the core starts in this process on a free port, with its data in a new folder (or AIC_CHECK_OUT),
// and the plugin is put in the data folder's plugins/ like a plugin installed from the site.
// The browser is Edge or Chrome, or the program in AIC_BROWSER; AIC_BROWSER_FLAGS adds flags (for example
// "--no-sandbox" for a browser run as root in a container).
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

process.env.AIC_NO_BROWSER = '1';
process.env.AIC_NO_UPDATE_CHECK = '1';
const { startCore } = await import('../../../packages/core/src/start.ts');
const { choose } = await import('../../../tests/e2e/start-helper.ts');

export const PLUGIN = 'rawdev.hwpx';
export const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(pluginDir, '../..');
export const out = process.env.AIC_CHECK_OUT ?? fs.mkdtempSync(path.join(os.tmpdir(), 'aic-hwpx-'));
fs.mkdirSync(out, { recursive: true });
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export type Any = Record<string, any>; // eslint-disable-line

export async function openCore(name: string) {
  const work = fs.mkdtempSync(path.join(out, `${name}-`));
  const data = path.join(work, 'data');
  const home = path.join(data, 'plugins', 'plugin-rawdev-hwpx');
  fs.mkdirSync(home, { recursive: true });
  for (const f of ['manifest.json', 'dist', 'ui', 'docs']) fs.cpSync(path.join(pluginDir, f), path.join(home, f), { recursive: true });
  const lines: string[] = [];
  const core = await startCore({ port: 0, data, language: 'en', pluginDirs: [path.join(repo, 'packages'), path.join(data, 'plugins')], log: (l: string) => lines.push(l), error: (l: string) => { lines.push(l); console.error('core:', l); } });
  const url = core.url as string;
  assert.ok(!url.endsWith(':4320'), 'port 4320 is not used');
  const client = new Client({ name: 'hwpx-check', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${core.keys.ai}` } } }));
  const raw = async (tool: string, args: Any = {}) => (await client.callTool({ name: tool, arguments: args })) as Any;
  const tool = async (tool_: string, args: Any = {}): Promise<Any> => { const r = await raw(tool_, args); if (r.structuredContent) return r.structuredContent; const t = r.content?.find((c: Any) => c.type === 'text')?.text ?? '{}'; try { return JSON.parse(t); } catch { return { text: t }; } };
  const made = await choose(url, core.keys.human, await tool('create_document', { plugin: PLUGIN, title: 'Document' }));
  assert.equal(made.ok, true, JSON.stringify(made));
  const doc = made.documentId;
  let base = made.revision;
  let no = 0;
  /** An operation of the AI. */
  const apply = async (steps: Any[], more: Any = {}) => {
    const r = await tool('apply_operation', { document: doc, request_id: `check-${(no += 1)}`, base_revision: base, steps, ...more });
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 600));
    base = r.revision;
    return r;
  };
  /** The HTTP the person's screen uses. */
  const person = async (where: string, body?: Any): Promise<Any> => (await fetch(`${url}/api/documents/${doc}/${where}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${core.keys.human}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })).json();
  /** When the person does something (here a memo), what the AI did so far goes into the shared history. */
  const settle = async () => { const r = await person('operations', { requestId: `person-${(no += 1)}`, base: await latest(), steps: [{ op: 'core.memo.add', input: { text: 'Looks good so far' } }] }); assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400)); base = r.revision; };
  /** Lets go of the person's cursor ([Done] in the host's top row). The cursor is the person's after the screen sends an operation. */
  const letGo = async () => { const r = await person('cursor', { action: 'done' }); assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400)); await latest(); };
  const latest = async () => { const r = await tool('read_changes', { document: doc }); if (r.latest ?? r.revision ?? r.base) base = r.latest ?? r.revision ?? r.base; return base; };
  const close = async () => { await client.close().catch(() => undefined); await core.close().catch(() => undefined); };
  return { work, url, doc, instance: made.instance as string, tool, raw, apply, latest, person, settle, letGo, lines, human: core.keys.human as string, engine: core, close, setBase: (b: string) => { base = b; } };
}
export type Core = Awaited<ReturnType<typeof openCore>>;

const EDGE = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find((p) => fs.existsSync(p as string)) as string;

/** Starts the browser with a new profile and opens the screen of the work. */
export async function openBrowser(core: Core, opts: { flags?: string[]; width?: number; height?: number } = {}) {
  assert.ok(EDGE, 'No Edge or Chrome found. Put the path of a browser in AIC_BROWSER');
  const profile = fs.mkdtempSync(path.join(core.work, 'profile-'));
  const browser: ChildProcess = spawn(EDGE, ['--headless=new', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, '--remote-debugging-port=0', ...(process.env.AIC_BROWSER_FLAGS ?? '').split(' ').filter(Boolean), ...(opts.flags ?? []), 'about:blank'], { stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 200 && !fs.existsSync(portFile); i += 1) await sleep(100);
  await sleep(100);
  const debug = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]);
  let page: Any | undefined;
  for (let i = 0; i < 100 && !page; i += 1) { try { page = ((await (await fetch(`http://127.0.0.1:${debug}/json`)).json()) as Any[]).find((t) => t.type === 'page'); } catch { /* still starting */ } if (!page) await sleep(100); }
  const ws = new WebSocket(page!.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r as () => void; });
  let seq = 0;
  const waits = new Map<number, (m: Any) => void>();
  const sessions = new Set<string>();
  const problems: string[] = [];
  const logs: string[] = [];
  const choosers: number[] = [];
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
    if (m.method === 'Page.fileChooserOpened') choosers.push(m.params.backendNodeId);
    if (m.method === 'Target.detachedFromTarget') sessions.delete(m.params.sessionId);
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
    throw new Error(`Waited too long: ${what}${last ? ` (${last.message})` : ''}`);
  };
  const evaluate = async (expression: string, contextId?: number, sessionId?: string) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, ...(contextId ? { contextId } : {}) }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const main = (expression: string) => evaluate(expression);
  let found: { id: string; session?: string; world: number } | null = null;
  /** Evaluates inside the plugin screen (in an isolated world). Finds the screen again when it reloads. */
  const frame = async (expression: string): Promise<any> => { // eslint-disable-line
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
          try { found = { id: f.id, session: s, world: (await send('Page.createIsolatedWorld', { frameId: f.id, worldName: 'check' }, s)).executionContextId }; break; } catch { /* look in the next place */ }
        }
      }
      if (!found) break;
      try { return await evaluate(expression, found.world, found.session); } catch (e) { if (!/Cannot find|No frame|not found|no answer|destroyed|navigated/i.test((e as Error).message)) throw e; found = null; }
    }
    throw new Error('The plugin screen was not found');
  };
  const size = (width: number, height: number, scale = 1) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
  await size(opts.width ?? 1500, opts.height ?? 1000);

  const open = async () => {
    found = null;
    const href = `${core.url}/#key=${core.human}`;
    await send('Page.navigate', { url: href });
    await waitFor(() => main(`document.readyState === 'complete'`), 'the host');
    await main(`(sessionStorage.setItem('aic-document', ${JSON.stringify(core.doc)}), true)`);
    await send('Page.navigate', { url: `${core.url}/` });
    await send('Page.navigate', { url: href });
    await waitFor(() => main(`(document.getElementById('view')?.getAttribute('src') ?? '').includes('/plugin/')`), 'the plugin screen', 20000);
    // records the calls the screen sends to the host (to read setPick)
    await main(`(() => { if (window.__sent) return true; window.__sent = []; addEventListener('message', (e) => { const d = e.data; if (d && d.aic === 1 && d.method) window.__sent.push({ at: performance.now(), method: d.method, params: d.method === 'addFile' ? { name: d.params.name } : JSON.parse(JSON.stringify(d.params ?? null)) }); }); return true; })()`);
    await waitFor(() => frame(`Boolean(document.getElementById('scene').dataset.base)`), 'the first drawing', 30000);
  };
  /** Covers the rest of the host so the plugin screen fills the window. Pictures are always of the whole window. */
  const alone = async (w: number, h: number) => {
    await size(w, h);
    await main(`(() => { const f = document.getElementById('view'); Object.assign(f.style, { position: 'fixed', left: '0', top: '0', width: '${w}px', height: '${h}px', zIndex: '99999', border: '0', maxWidth: 'none', maxHeight: 'none' }); return true; })()`);
    await sleep(250);
  };
  const at = async () => main(`(() => { const b = document.getElementById('view').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
  const pointer = (type: string, p: { x: number; y: number }, more: Any = {}) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' || type === 'mouseMoved' ? 0 : 1, clickCount: 1, ...more });
  const move = (p: { x: number; y: number }, more: Any = {}) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, buttons: 0, ...more });
  /** Clicks a point in the plugin screen. modifiers: Alt 1, Ctrl 2, Meta 4, Shift 8. */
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
  /** The middle of an element in the screen. */
  const middle = (selector: string) => waitFor(() => frame(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n) return null; n.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const r = n.getBoundingClientRect(); return r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`), selector);
  const press = async (selector: string, modifiers = 0) => click(await middle(selector), modifiers);
  const shoot = async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
  const photo = async (file: string) => fs.writeFileSync(path.join(out, file), await shoot());
  const calls = async (method: string) => (await main(`window.__sent.filter((x) => x.method === ${JSON.stringify(method)})`)) as Any[];
  const close = async () => { await Promise.race([send('Browser.close').catch(() => undefined), sleep(2000)]); browser.kill(); ws.close(); };
  return { send, main, frame, size, open, alone, click, move, drag, wheel, key, press, middle, photo, calls, waitFor, problems, logs, choosers, close, at };
}
export type Browser = Awaited<ReturnType<typeof openBrowser>>;
