import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export type Any = Record<string, any>; // CDP and local core response envelopes
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until<T>(fn: () => T | Promise<T>, label: string, timeout = 35000): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeout;
  let last: unknown;
  do {
    try { const value = await fn(); if (value) return value as NonNullable<T>; } catch (err) { last = err; }
    await pause(90);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}${last ? `: ${last}` : ''}`);
}

export async function chromium(work: string) {
  const exe = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].find((file) => file && fs.existsSync(file));
  assert.ok(exe, 'Set AIC_BROWSER to a local Chromium executable');
  const profile = fs.mkdtempSync(path.join(work, 'browser-'));
  const child: ChildProcess = spawn(exe, ['--headless=new', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-default-apps', '--disable-sync',
    '--window-size=1580,1060', '--remote-debugging-port=0', '--autoplay-policy=no-user-gesture-required',
    `--user-data-dir=${profile}`, ...(process.env.AIC_CHECK_BROWSER_FLAGS ?? '').split(' ').filter(Boolean), 'about:blank'],
  { windowsHide: true, stdio: 'ignore' });
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    const port = await until(() => fs.existsSync(portFile) && Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]), 'the isolated browser');
    const target = await until(async () => ((await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as Any[]).find((item) => item.type === 'page'), 'a browser target');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error('Could not connect to the isolated browser'));
    });
    const pending = new Map<number, (message: Any) => void>();
    const frames = new Set<string>();
    const exceptions: string[] = [];
    let seq = 0;
    const send = (method: string, params: Any = {}, sessionId?: string, ms = 10000) => new Promise<Any>((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Browser command timed out: ${method}`)); }, ms);
      pending.set(id, (message) => { clearTimeout(timer); if (message.error) reject(new Error(`${method}: ${message.error.message}`)); else resolve(message.result); });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
    ws.onmessage = (event) => {
      const message = JSON.parse(String(event.data));
      const p = message.params;
      if (message.id) { pending.get(message.id)?.(message); pending.delete(message.id); }
      else if (message.method === 'Target.attachedToTarget') {
        frames.add(p.sessionId);
        void Promise.allSettled([send('Runtime.enable', {}, p.sessionId), send('Page.enable', {}, p.sessionId)]);
      } else if (message.method === 'Target.detachedFromTarget') frames.delete(p.sessionId);
      else if (message.method === 'Runtime.exceptionThrown') exceptions.push(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text);
    };
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
    await send('Emulation.setDeviceMetricsOverride', { width: 1580, height: 1060, deviceScaleFactor: 1, mobile: false });
    async function evaluate(expression: string, sessionId?: string, contextId?: number) {
      const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, ...(contextId ? { contextId } : {}) }, sessionId, 35000);
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    }
    const main = (expression: string) => evaluate(expression);
    let view: { frameId: string; sessionId?: string; contextId: number } | undefined;
    async function getView() {
      for (const sessionId of [undefined, ...frames]) {
        const result = await send('Page.getFrameTree', {}, sessionId).catch(() => null);
        if (!result) continue;
        const walk = (entry: Any): Any[] => [entry.frame, ...(entry.childFrames ?? []).flatMap(walk)];
        const frame = walk(result.frameTree).find((f) => f.url.includes('/plugin/rawdev.2d-storyboard/ui/'));
        if (!frame) continue;
        const realm = await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'aic-2d-test' }, sessionId).catch(() => null);
        if (realm) return { frameId: frame.id, sessionId, contextId: realm.executionContextId };
      }
    }
    async function frame(expression: string) {
      view ??= await until(getView, 'the storyboard plugin iframe');
      try { return await evaluate(expression, view.sessionId, view.contextId); } catch (err) {
        if (!/context|frame|navigat/i.test(String(err))) throw err;
        view = await until(getView, 'the refreshed storyboard iframe');
        return evaluate(expression, view.sessionId, view.contextId);
      }
    }
    const click = (selector: string) => frame(`(() => {const item = document.querySelector(${JSON.stringify(selector)}); if (!item || item.disabled) throw Error('Control is unavailable'); item.click(); return true; })()`);
    async function pointerClick(selector: string) {
      const point = await frame(`(()=>{const item=document.querySelector(${JSON.stringify(selector)});if(!item||item.disabled)throw Error('Control is unavailable');item.scrollIntoView({block:'center',inline:'center'});const box=item.getBoundingClientRect();if(box.width<1||box.height<1)throw Error('Control is not visible');return {x:box.left+box.width/2,y:box.top+box.height/2};})()`);
      const offset = await main(`(()=>{const box=document.getElementById('view').getBoundingClientRect();return {x:box.left,y:box.top}})()`);
      const at = { x: point.x + offset.x, y: point.y + offset.y, button: 'left', clickCount: 1 };
      await send('Input.dispatchMouseEvent', { ...at, type: 'mousePressed', buttons: 1 });
      await send('Input.dispatchMouseEvent', { ...at, type: 'mouseReleased', buttons: 0 });
    }
    async function upload(selector: string, files: string[]) {
      view ??= await until(getView, 'the storyboard plugin iframe');
      const remote = await send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(selector)})`, contextId: view.contextId }, view.sessionId);
      assert.ok(remote.result.objectId, `Missing file input ${selector}`);
      await send('DOM.setFileInputFiles', { files, objectId: remote.result.objectId }, view.sessionId);
    }
    async function open(url: string, human: string, doc: string) {
      view = undefined;
      await send('Page.navigate', { url: 'about:blank' });
      await until(() => main(`location.href === 'about:blank'`), 'the previous browser document has been discarded');
      const source = `if (window === top && location.origin === ${JSON.stringify(url)}) sessionStorage.setItem('aic-document', ${JSON.stringify(doc)});`;
      const boot = await send('Page.addScriptToEvaluateOnNewDocument', { source });
      try {
        await send('Page.navigate', { url: `${url}/#key=${human}` });
        view = await until(getView, 'assigned local storyboard');
        await until(() => main(`sessionStorage.getItem('aic-document') === ${JSON.stringify(doc)}`), 'selected isolated work');
      } finally { await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: boot.identifier }); }
    }
    const photo = async (file: string) => fs.writeFileSync(file, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    return { send, main, frame, click, pointerClick, upload, open, photo, exceptions, close: async () => {
      await send('Browser.close', {}, undefined, 2000).catch(() => undefined);
      child.kill();
      ws.close();
    } };
  } catch (err) {
    child.kill();
    throw err;
  }
}
