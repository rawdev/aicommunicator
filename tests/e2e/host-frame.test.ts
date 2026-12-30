// 주 화면의 플러그인 iframe 과 알림 연결(packages/host-ui/src/host.js). 화면을 바꿀 때 앞 화면이 남거나 섞이지 않고, 떠난 화면이 연결을 쥐고 있지 않는다.
// 브라우저에서 실제로 여는 확인은 tests/browser/screen-swap.check.mjs 다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const host = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n');

function slice(from: string, to: string): string {
  const a = host.indexOf(from);
  const b = host.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
  return host.slice(a, b);
}

interface Frame { attrs: Map<string, string>; sent: Record<string, unknown>[]; contentWindow: { postMessage: (m: Record<string, unknown>) => void }; replacedBy?: Frame }

function fakeFrame(page: { shown: Frame | null }, attrs: [string, string][]): Frame {
  const sent: Record<string, unknown>[] = [];
  const f = {
    attrs: new Map(attrs), sent, contentWindow: { postMessage: (m: Record<string, unknown>) => void sent.push(m) },
    getAttribute: (k: string) => f.attrs.get(k) ?? null,
    setAttribute: (k: string, v: string) => void f.attrs.set(k, v),
    removeAttribute: (k: string) => void f.attrs.delete(k),
    cloneNode: () => fakeFrame(page, [...f.attrs]),
    replaceWith: (next: Frame) => void (page.shown = next),
  } as Frame & Record<string, unknown>;
  return f;
}

function screens() {
  const page: { shown: Frame | null } = { shown: null };
  page.shown = fakeFrame(page, [['id', 'view'], ['sandbox', 'allow-scripts']]);
  let onMessage: (e: { source: unknown; data: unknown }) => Promise<void> = async () => undefined;
  let finish: (v: unknown) => void = () => undefined;
  const quiet = () => undefined;
  const env = vm.createContext({
    frame: page.shown, frameReady: false, frameEdit: null, frameUsed: false, frameRenders: false, pluginRenders: false, mainShowOk: false, screenKind: 'plugin', documentId: 'd1', latestRev: 'h1', drawnRev: null,
    renderTokens: new Map(), renderedRevs: new Set(),
    window: { addEventListener: (_k: string, f: typeof onMessage) => void (onMessage = f) },
    METHODS: { slow: () => new Promise((r) => (finish = r)) },
    newScreenGeneration: quiet, readySupportsShow: () => false, resendShow: quiet, postTurnsNotice: quiet, closeAiShow: quiet, setStatus: quiet, t: (s: string) => s,
  });
  vm.runInContext([slice('function post(msg) {', '\n/**\n * 플러그인 화면을 올린다'), slice('function loadFrame(src, shownFor) {', '\nfunction isSteps'), slice('function validMessage(d) {', '\n// EventSource')].join('\n'), env);
  const run = (js: string) => vm.runInContext(js, env) as unknown;
  return { page, run, says: (f: Frame, data: Record<string, unknown>) => onMessage({ source: f.contentWindow, data: { aic: 1, ...data } }), finish: (v: unknown) => finish(v) };
}

test('다른 화면을 올리면 새 iframe 으로 바꾸고, 앞 화면이 늦게 보낸 ready 는 새 화면의 것으로 보지 않는다', async () => {
  const s = screens();
  s.run(`loadFrame('a.html', 'd1 p1')`);
  const a = s.page.shown!;
  s.run(`loadFrame('b.html', 'd2 p1')`);
  const b = s.page.shown!;
  assert.notEqual(a, b, '새 iframe 이다');
  assert.deepEqual(Object.fromEntries(b.attrs), { id: 'view', sandbox: 'allow-scripts', src: 'b.html', 'data-for': 'd2 p1' }, 'sandbox 를 잃지 않는다');
  await s.says(a, { event: 'ready' });
  assert.equal(s.run('frameReady'), false);
  await s.says(b, { event: 'ready' });
  assert.equal(s.run('frameReady'), true);
  s.run(`loadFrame('about:blank')`);
  assert.equal(s.page.shown!.attrs.has('data-for'), false);
});

test('앞 화면이 부른 것의 답은 그사이 올라온 새 화면에 보내지 않는다', async () => {
  const s = screens();
  s.run(`loadFrame('a.html', 'd1 p1')`);
  const a = s.page.shown!;
  await s.says(a, { event: 'ready' });
  const asked = s.says(a, { id: 1, method: 'slow' });
  s.run(`loadFrame('b.html', 'd2 p1')`);
  const b = s.page.shown!;
  await s.says(b, { event: 'ready' });
  s.finish('앞 작업의 내용');
  await asked;
  assert.deepEqual(b.sent.filter((m) => 'id' in m), []);
  const again = s.says(b, { id: 1, method: 'slow' });
  s.finish('새 작업의 내용');
  await again;
  assert.deepEqual(b.sent.filter((m) => 'id' in m).map((m) => m.result), ['새 작업의 내용']);
});

test('화면을 떠나면 알림 연결 둘을 놓고, 뒤로 가기로 돌아오면 다시 잇는다', () => {
  const listeners = new Map<string, (e: object) => void>();
  const done: string[] = [];
  const env = vm.createContext({
    window: { addEventListener: (k: string, f: (e: object) => void) => listeners.set(k, f) },
    dropScreenPick: () => undefined, dropTextPick: () => undefined, documentId: 'd1',
    stream: { abort: () => done.push('작업의 알림을 놓음') }, globalStream: { abort: () => done.push('전체 알림을 놓음') },
    listen: (d: string) => done.push(`작업의 알림을 이음 ${d}`), listenGlobal: () => done.push('전체 알림을 이음'),
  });
  vm.runInContext(slice("window.addEventListener('pagehide'", '\n/** 작업을 연다.'), env);
  listeners.get('pageshow')!({ persisted: false });
  assert.deepEqual(done, [], '처음 열 때는 start 가 잇는다');
  listeners.get('pagehide')!({});
  assert.deepEqual(done.splice(0), ['작업의 알림을 놓음', '전체 알림을 놓음']);
  listeners.get('pageshow')!({ persisted: true });
  assert.deepEqual(done.sort(), ['작업의 알림을 이음 d1', '전체 알림을 이음']);
});
