// 중개기(relay.md)의 호스트 쪽. 코어의 HTTP 입구(GET/POST /api/documents/:doc/relay, GET .../relays, GET .../relay-log)를 실제 HTTP 로 부르고,
// 호스트 화면의 부름과 확인 창과 띠(host.js 조각)를 vm 으로 돌린다. 중개기와 일반 MCP 서버는 tests/fixtures 의 표준 입출력 프로세스다. 실제
// 브라우저로 보는 것은 tests/browser/relay.check.mjs 다.
import { koreanHost } from './host-lang.ts';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { AI_ID, Auth, fixedConnections, HUMAN_ID, Links, MemorySecretStore, Relays, type ConnectionDef, type LoadedPlugin } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { story, world } from '../conformance/helpers.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const RELAY = path.resolve(here, '../fixtures/relay-server.mjs');
const TOOLS = path.resolve(here, '../fixtures/mcp-tools-server.mjs');
const dirs: string[] = [];
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

async function until(check: () => boolean | Promise<boolean>, what: string, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`기다리다 끝남: ${what}`);
    await new Promise((r) => setTimeout(r, 30));
  }
}

/** 시험용 플러그인(스토리 + 중개기 항목 둘), 코어의 HTTP 서버, 사람과 AI 의 키. */
async function relayCore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-relay-e2e-'));
  dirs.push(dir);
  const relayLog = path.join(dir, 'relay-calls.jsonl');
  const plugin: LoadedPlugin = {
    ...story,
    manifest: {
      ...story.manifest,
      requires: {
        os: 'any',
        external: [
          { name: 'Company DB', kind: 'relay', account: 'none', install: true, relay: { connection: 'company-db', actions: ['read_view', 'slow'] } },
          { name: 'Tools', kind: 'relay', account: 'none', install: true, relay: { connection: 'tools-mcp', actions: ['query', 'delete_all', 'echo_text'] } },
        ],
      },
    },
  };
  const w = await world(undefined, [plugin]);
  const defs: Record<string, ConnectionDef> = {
    'company-db': { transport: 'stdio', command: process.execPath, args: [RELAY], relay: true, env: { AIC_TEST_RELAY_LOG: relayLog } },
    'tools-mcp': { transport: 'stdio', command: process.execPath, args: [TOOLS], relay: true },
  };
  w.engine.connections = fixedConnections(defs);
  const secrets = new MemorySecretStore();
  const links = new Links(w.engine, { secrets, timeoutMs: 5000 });
  const relays = new Relays(w.engine, { secrets });
  const auth = new Auth(w.storage);
  const aiKey = await auth.issue(AI_ID);
  const humanKey = await auth.issue(HUMAN_ID);
  const core: CoreServer = await startCoreServer({ engine: w.engine, auth, plugins: new Map([[plugin.manifest.id, plugin]]), port: 0, links, relays });
  const screen = await w.tx((t) => w.engine.editing(t));
  const api = async (key: string, method: 'GET' | 'POST', what: string, body?: Record<string, unknown>, query?: Record<string, string>) => {
    const q = query ? `?${new URLSearchParams(query)}` : '';
    const res = await fetch(`${core.url}/api/documents/${w.documentId}/${what}${q}`, {
      method,
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  /** 사람의 화면이 듣는 알림 연결을 연다. 중개기는 이것이 열려 있는 동안만 부른다. */
  const openScreen = async () => {
    const ctl = new AbortController();
    const res = await fetch(`${core.url}/api/documents/${w.documentId}/events`, { headers: { authorization: `Bearer ${humanKey}` }, signal: ctl.signal });
    assert.equal(res.status, 200);
    const reader = res.body!.getReader();
    const kinds: string[] = [];
    void (async () => {
      const dec = new TextDecoder();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          for (const m of dec.decode(value).matchAll(/^event: (\S+)/gm)) kinds.push(m[1]);
        }
      } catch {
        // 닫았다
      }
    })();
    return { close: () => ctl.abort(), kinds };
  };
  const events = () => (fs.existsSync(relayLog) ? fs.readFileSync(relayLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const close = async () => {
    await core.close();
    await relays.close();
    await links.close();
    await w.storage.close();
  };
  return { ...w, plugin, core, aiKey, humanKey, screen, api, openScreen, events, relays, close };
}

test('HTTP 입구: AI 키는 모두 person_only 다. 사람의 화면(사람 키의 알림 연결)이 없으면 부르지 않고, 허락 전에는 approval_required 다. 허락하면 부른다', async () => {
  const t = await relayCore();
  let screen: Awaited<ReturnType<typeof t.openScreen>> | null = null;
  try {
    const call = (key: string, extra: Record<string, unknown> = {}) => t.api(key, 'POST', 'relay', { action: 'call', instance: t.screen, name: 'Company DB', call: 'read_view', input: { view: 'orders' }, ...extra });
    for (const r of [
      await call(t.aiKey),
      await t.api(t.aiKey, 'GET', 'relay', undefined, { instance: t.screen, name: 'Company DB' }),
      await t.api(t.aiKey, 'POST', 'relay', { action: 'approve', instance: t.screen, name: 'Company DB', digest: 'x' }),
      await t.api(t.aiKey, 'POST', 'relay', { action: 'disconnect', connection: 'company-db' }),
      await t.api(t.aiKey, 'GET', 'relays'),
      await t.api(t.aiKey, 'GET', 'relay-log'),
    ]) {
      assert.deepEqual([r.ok, r.error, r.reason], [false, 'PERMISSION_DENIED', 'person_only'], JSON.stringify(r));
    }
    const closed = await call(t.humanKey);
    assert.deepEqual([closed.error, closed.reason], ['INVALID_STATE', 'screen_closed']);
    screen = await t.openScreen();
    await until(async () => (await call(t.humanKey)).reason === 'approval_required', '화면이 열리면 허락을 묻는다');
    const view = await t.api(t.humanKey, 'GET', 'relay', undefined, { instance: t.screen, name: 'Company DB' });
    assert.equal(view.ok, true, JSON.stringify(view));
    assert.equal(view.server.kind, 'relay');
    const approved = await t.api(t.humanKey, 'POST', 'relay', { action: 'approve', instance: t.screen, name: 'Company DB', digest: view.digest });
    assert.equal(approved.ok, true, JSON.stringify(approved));
    const r = await call(t.humanKey);
    assert.deepEqual(r, { ok: true, data: { view: 'orders', rows: [{ id: 1, name: '주문 1' }, { id: 2, name: '주문 2' }], token: 'none' } });
    const bar = await t.api(t.humanKey, 'GET', 'relays');
    assert.deepEqual(bar.relays.map((x: { connection: string }) => x.connection), ['company-db']);
    assert.equal(bar.logCount, 1);
    const log = await t.api(t.humanKey, 'GET', 'relay-log');
    assert.equal(log.lines.length, 1);
    assert.ok(!JSON.stringify(log).includes('주문'), '기록에 내용이 없다');
    await until(() => screen!.kinds.includes('relay'), '띠를 다시 그리라는 relay 알림');
    // 몸의 action 이 틀리면 거절한다
    const bad = await t.api(t.humanKey, 'POST', 'relay', { action: 'drop' });
    assert.deepEqual([bad.ok, bad.error], [false, 'INVALID_INPUT']);
  } finally {
    screen?.close();
    await t.close();
  }
});

test('HTTP 입구: 호스트가 요청을 끊으면(화면이 닫힘) 코어가 호출을 취소하고 중개기에 취소 알림이 간다', async () => {
  const t = await relayCore();
  // 화면 열기도 try 안에서 한다. 실패해도 코어를 닫아야 시험 실행이 멈추지 않는다
  let screen: Awaited<ReturnType<typeof t.openScreen>> | null = null;
  try {
    screen = await t.openScreen();
    const view = await t.api(t.humanKey, 'GET', 'relay', undefined, { instance: t.screen, name: 'Company DB' });
    await t.api(t.humanKey, 'POST', 'relay', { action: 'approve', instance: t.screen, name: 'Company DB', digest: view.digest });
    const ctl = new AbortController();
    const pending = fetch(`${t.core.url}/api/documents/${t.documentId}/relay`, {
      method: 'POST',
      headers: { authorization: `Bearer ${t.humanKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'call', instance: t.screen, name: 'Company DB', call: 'slow', input: { ms: 20_000 } }),
      signal: ctl.signal,
    }).catch((e: Error) => e);
    await until(() => t.events().some((e) => e.event === 'call' && e.action === 'slow'), '느린 호출이 닿음');
    ctl.abort();
    assert.ok((await pending) instanceof Error);
    await until(() => t.events().some((e) => e.event === 'cancelled'), '중개기가 받은 취소 알림');
    const log = await t.api(t.humanKey, 'GET', 'relay-log');
    await until(async () => (await t.api(t.humanKey, 'GET', 'relay-log')).lines.at(-1)?.result === 'cancelled', '기록의 취소');
    assert.ok(log.ok);
  } finally {
    screen?.close();
    await t.close();
  }
});

// ---- 호스트 화면(host.js 조각을 vm 으로) ----

const HOST = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8');
function slice(from: string, to: string): string {
  const a = HOST.indexOf(from);
  const b = HOST.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
  return HOST.slice(a, b);
}

/** vm 의 가짜 DOM 노드. 글자, 속성, 자식, hidden, checked, 사건만 다룬다. */
class FakeNode {
  hidden = false;
  checked = false;
  disabled = false;
  value: string;
  children: Array<FakeNode | string> = [];
  private listeners = new Map<string, Array<() => void>>();
  constructor(
    readonly tag: string,
    readonly props: Record<string, unknown> = {},
    children: unknown[] = [],
  ) {
    this.value = String(props.value ?? '');
    if (props.hidden === true) this.hidden = true;
    const on = props.on as Record<string, () => void> | undefined;
    for (const [ev, fn] of Object.entries(on ?? {})) this.addEventListener(ev, fn);
    this.replaceChildren(...children);
  }
  get className(): string {
    return String(this.props.class ?? '');
  }
  addEventListener(ev: string, fn: () => void) {
    this.listeners.set(ev, [...(this.listeners.get(ev) ?? []), fn]);
  }
  fire(ev: string) {
    for (const fn of this.listeners.get(ev) ?? []) fn();
  }
  replaceChildren(...kids: unknown[]) {
    this.children = (kids.flat(Infinity) as unknown[]).filter((c) => c !== null && c !== undefined && c !== false).map((c) => (c instanceof FakeNode ? c : String(c)));
  }
  get text(): string {
    return this.children.map((c) => (typeof c === 'string' ? c : c.text)).join(' ');
  }
  all(pred: (n: FakeNode) => boolean): FakeNode[] {
    const out: FakeNode[] = [];
    for (const c of this.children) if (c instanceof FakeNode) out.push(...(pred(c) ? [c] : []), ...c.all(pred));
    return out;
  }
}

async function hostHarness(t: Awaited<ReturnType<typeof relayCore>>) {
  const code = [
    'let screenGen = 0; let renderTokens = new Map(); let renderedRevs = new Set(); let drawnRev = null; function dropScreenPick() {}',
    slice('// 화면의 진행 중인 relayCall', '\n// 화면에서 고르기만 하고 보내지 않은 것'),
    slice('async function api(path, init = {}) {', '\nfunction post(msg)'),
    slice('function refusalText(res) {', '\n/** 저장소의 알림(StorageView'),
    slice('function makerLabel(m) {', '\n/** 소개 화면의 만든 곳 한 줄. */'),
    slice('function sizeText(bytes) {', '\n}\n') + '\n}',
    slice('// ---- 중개기(relay.md) ----', '\nconst METHODS = {'),
    slice('// 중개기 표시(띠)와 머리줄의 기록 버튼', '\nstart();'),
  ].join('\n');
  const dialogs: Array<{ text: string; lines: string[]; opts: Record<string, unknown> }> = [];
  const waiting: Array<(v: boolean) => void> = [];
  const statuses: Array<[string, boolean]> = [];
  const elements = new Map<string, FakeNode>([
    ['relayBar', new FakeNode('div', { hidden: true })],
    ['relayLogOpen', new FakeNode('button', { hidden: true })],
  ]);
  const env = vm.createContext({
    ...koreanHost(),
    URL,
    URLSearchParams,
    AbortController,
    Date,
    fetch: (p: string, init: RequestInit) => fetch(`${t.core.url}${p}`, init),
    key: t.humanKey,
    documentId: t.documentId,
    shownInstance: t.screen,
    setStatus: (text: string, bad = false) => statuses.push([text, bad]),
    STORAGE_REFUSALS: () => ({}),
    TRANSFER_REFUSALS: () => ({}),
    cursorLabel: () => null,
    storageLabelOf: (x: string) => x,
    document: { getElementById: (id: string) => elements.get(id) },
    h: (tag: string, props: Record<string, unknown> | null, ...children: unknown[]) => new FakeNode(tag, props ?? {}, children),
    button: (label: string, onClick: () => void, cls = 'btn', extra: Record<string, unknown> = {}) => new FakeNode('button', { class: cls, on: { click: onClick }, ...extra }, [label]),
    /** 호스트의 묻는 창. 사람이 누를 때까지(시험이 waiting 의 것을 부를 때까지) 기다린다. */
    confirmDialog: (text: string, lines: string[], opts: Record<string, unknown>) => {
      dialogs.push({ text, lines, opts });
      return new Promise<boolean>((resolve) => waiting.push(resolve));
    },
  });
  vm.runInContext(code, env);
  // 답은 relayCall 의 답이다. 시험은 칸을 골라 읽는다
  const run = (expr: string) => vm.runInContext(expr, env) as Promise<{ ok?: boolean; error?: string; reason?: string; summary?: string; data?: unknown }>;
  const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x));
  return { env, dialogs, waiting, statuses, elements, run, plain };
}

test('호스트 화면: relayCall 은 허락이 없으면 iframe 밖의 확인 창을 띄우고, [연결] 뒤에 다시 부른다. 화면에는 받은 데이터만 간다. [취소] 하면 같은 화면에서는 다시 묻지 않는다', async () => {
  const t = await relayCore();
  // 화면 열기도 try 안에서 한다. 실패해도 코어를 닫아야 시험 실행이 멈추지 않는다
  let screen: Awaited<ReturnType<typeof t.openScreen>> | null = null;
  try {
    screen = await t.openScreen();
    const host = await hostHarness(t);
    const pending = host.run(`relayCallFor(documentId, shownInstance, { name: 'Company DB', action: 'read_view', input: { view: 'orders' } })`);
    await until(() => host.dialogs.length === 1, '확인 창');
    const d = host.dialogs[0];
    assert.equal(d.text, `플러그인 ${t.plugin.manifest.title} 이 중개기 사내 DB 중개기 를 통해 바깥과 데이터를 주고받으려고 합니다.`);
    const lines = host.plain(d.lines);
    assert.deepEqual(lines.slice(0, 3), [
      `플러그인: ${t.plugin.manifest.title} (aic.story ${t.plugin.manifest.version}), 만든 곳: 공식`,
      '중개기: 사내 DB 중개기 0.1.0, 만든 사람: 시험 회사 (중개기가 스스로 밝힌 것입니다)',
      '데이터가 가는 곳: 사내 SQL Server db01 (db01.example.test)',
    ]);
    assert.ok(lines[3].startsWith('실행 명령: ') && lines[3].includes('relay-server.mjs'), lines[3]);
    assert.ok(lines.includes('연결 이름: company-db. 이 허락은 저장소 Default 에만 쓰입니다'));
    assert.ok(lines.some((l: string) => l.includes('묻지 않고, 클릭 없이, AI 를 거치지 않고')));
    assert.ok(lines.some((l: string) => l.startsWith('AIC 는 중개기를 검사하지 않습니다')));
    assert.equal(d.opts.ok, '연결');
    assert.match((d.opts.extra as FakeNode).text, /정해 둔 뷰 읽기 \(read_view, 읽기\)/);
    host.waiting.shift()!(true);
    const out = host.plain(await pending);
    assert.deepEqual(out, { ok: true, data: { view: 'orders', rows: [{ id: 1, name: '주문 1' }, { id: 2, name: '주문 2' }], token: 'none' } });
    assert.ok(!JSON.stringify(out).includes('relay-server.mjs') && !JSON.stringify(out).includes('db01'), '화면에는 실행 명령과 가는 곳이 가지 않는다');
    // 허락한 뒤에는 창 없이 부른다
    assert.equal(host.plain(await host.run(`relayCallFor(documentId, shownInstance, { name: 'Company DB', action: 'read_view', input: { view: 'orders' } })`)).ok, true);
    assert.equal(host.dialogs.length, 1);

    // 띠: 그 작업의 화면이 부른 중개기마다 한 줄. 어느 화면이, 어느 중개기를 통해, 어디로, 끊는 방법
    await host.run('refreshRelayBar()');
    const bar = host.elements.get('relayBar')!;
    assert.equal(bar.hidden, false);
    assert.equal(host.elements.get('relayLogOpen')!.hidden, false);
    const line = bar.children[0] as FakeNode;
    assert.match(line.text, /\[.+\] 화면이 \[사내 DB 중개기\] 를 통해 \[사내 SQL Server db01 \(db01\.example\.test\)\] 와 데이터를 주고받고 있습니다\. 의도하지 않았다면 \[끊기\] 를 누르세요\./);
    assert.match(line.text, /중개기 연결됨/);
    assert.equal(line.className, 'relay-line');
    // 호출 중에는 더 눈에 띈다
    const slow = host.run(`relayCallFor(documentId, shownInstance, { name: 'Company DB', action: 'slow', input: { ms: 1500 } })`);
    await until(async () => {
      await host.run('refreshRelayBar()');
      return (bar.children[0] as FakeNode).className === 'relay-line busy';
    }, '호출 중 표시');
    assert.match((bar.children[0] as FakeNode).text, /주고받는 중/);
    assert.equal(host.plain(await slow).ok, true);

    // 기록 창: 크기와 해시만 있고 내용은 없다
    const logShown = host.run('openRelayLog()');
    await until(() => host.dialogs.length === 2, '기록 창');
    const logDialog = host.dialogs[1];
    assert.equal(logDialog.text, '이 작업의 중개기 호출 기록');
    assert.equal(logDialog.opts.noCancel, true);
    const table = logDialog.opts.extra as FakeNode;
    assert.equal(table.all((n) => n.tag === 'tr').length, 1 + 3, '머리 한 줄과 호출 셋');
    assert.ok(!table.text.includes('주문'), '기록 창에 내용이 없다');
    assert.match(table.text, /성공/);
    host.waiting.shift()!(true);
    await logShown;

    // [끊기]: 프로세스를 끝내고 띠를 지운다. 다시 부르면 다시 묻고, [취소] 하면 같은 화면에서는 다시 묻지 않는다
    const disconnect = (bar.children[0] as FakeNode).all((n) => n.props['data-relay-disconnect'] === 'company-db')[0];
    disconnect.fire('click');
    await until(() => host.statuses.some(([s]) => s.startsWith('사내 DB 중개기 를 끊었습니다')), '끊기');
    await until(async () => {
      await host.run('refreshRelayBar()');
      return bar.hidden === true;
    }, '띠가 사라짐');
    assert.deepEqual(t.relays.running(), []);
    const again = host.run(`relayCallFor(documentId, shownInstance, { name: 'Company DB', action: 'read_view', input: { view: 'orders' } })`);
    await until(() => host.dialogs.length === 3, '다시 묻는 확인 창');
    host.waiting.shift()!(false);
    const cancelled = host.plain(await again) as { ok: boolean; error: string; reason: string };
    assert.deepEqual([cancelled.ok, cancelled.error, cancelled.reason], [false, 'CANCELLED', 'relay_cancelled']);
    assert.equal(host.plain(await host.run(`relayCallFor(documentId, shownInstance, { name: 'Company DB', action: 'read_view', input: { view: 'orders' } })`)).reason, 'relay_cancelled');
    assert.equal(host.dialogs.length, 3, '같은 화면에서는 창을 다시 띄우지 않는다');
    // 플러그인 화면이 ready 를 다시 보내도(newScreenGeneration) 다시 묻지 않는다. 화면이 스스로 창을 거듭 띄우지 못하게 한다
    await host.run('newScreenGeneration()');
    assert.equal(host.plain(await host.run(`relayCallFor(documentId, shownInstance, { name: 'Company DB', action: 'read_view', input: { view: 'orders' } })`)).reason, 'relay_cancelled');
    assert.equal(host.dialogs.length, 3);
    // 주 화면을 다시 열면(showScreen 이 부르는 newScreenGeneration(true)) 다시 묻는다
    assert.match(slice('async function showScreen() {', '\n}\n'), /shownInstance = screen\.instance;[\s\S]*?newScreenGeneration\(true\);/);
    await host.run('newScreenGeneration(true)');
    const third = host.run(`relayCallFor(documentId, shownInstance, { name: 'Company DB', action: 'read_view', input: { view: 'orders' } })`);
    await until(() => host.dialogs.length === 4, '화면이 바뀐 뒤의 확인 창');
    host.waiting.shift()!(true);
    assert.equal(host.plain(await third).ok, true);

    // 부르는 사이 화면이 바뀌면 답 대신 거절이고 코어는 호출을 취소한다
    const during = host.run(`relayCallFor(documentId, shownInstance, { name: 'Company DB', action: 'slow', input: { ms: 20000 } })`);
    await until(() => t.events().filter((e) => e.event === 'call' && e.action === 'slow').length === 2, '두 번째 느린 호출이 닿음');
    await host.run('newScreenGeneration()');
    const gone = host.plain(await during) as { reason: string; summary: string };
    assert.deepEqual([gone.reason, gone.summary], ['relay_cancelled', '화면이 바뀌어 중개기 호출을 그만두었습니다']);
    await until(() => t.events().some((e) => e.event === 'cancelled'), '중개기가 받은 취소 알림');
  } finally {
    screen?.close();
    await t.close();
  }
});

test('호스트 화면: 일반 MCP 서버의 확인 창은 맨 위에 AIC 용이 아니라는 경고, 아무것도 골라 두지 않음, 위험한 도구의 경고, 고른 도구마다의 글, 하나 이상 고른 뒤의 [연결] 이다', async () => {
  const t = await relayCore();
  // 화면 열기도 try 안에서 한다. 실패해도 코어를 닫아야 시험 실행이 멈추지 않는다
  let screen: Awaited<ReturnType<typeof t.openScreen>> | null = null;
  try {
    screen = await t.openScreen();
    const host = await hostHarness(t);
    const pending = host.run(`relayCallFor(documentId, shownInstance, { name: 'Tools', action: 'query', input: { sql: 'select 1' } })`);
    await until(() => host.dialogs.length === 1, '확인 창');
    const d = host.dialogs[0];
    assert.equal(d.text, '주의: 이 서버는 AIC 용 중개기가 아닙니다. 데이터가 어디로 가는지 밝히지 않았고 AIC 는 이 서버를 검사하지 않습니다.');
    assert.equal(d.opts.warn, true);
    const lines = host.plain(d.lines) as string[];
    assert.ok(lines.includes('데이터가 가는 곳: 서버가 밝히지 않았습니다'));
    assert.ok(lines.some((l) => l.startsWith('실행 명령: ') && l.includes('mcp-tools-server.mjs')));
    assert.ok(lines.includes('도구의 표시(읽기 전용, 쓰기나 지우기, 바깥과 통신)는 서버가 스스로 단 것이라 믿을 근거가 아닙니다'));
    const extra = d.opts.extra as FakeNode;
    const canOk = d.opts.canOk as () => boolean;
    const boxes = extra.all((n) => n.tag === 'input');
    assert.deepEqual(boxes.map((b) => [b.value, b.checked]), [['query', false], ['delete_all', false], ['echo_text', false]], '처음에는 아무것도 골라 두지 않는다');
    assert.equal(canOk(), false, '고르기 전에는 [연결] 을 누를 수 없다');
    const tools = extra.all((n) => n.className.startsWith('relay-tool') && n.className !== 'relay-tools');
    const risky = Object.fromEntries(tools.map((n) => [n.all((x) => x.tag === 'input')[0].value, n.props['data-relay-risky']]));
    assert.deepEqual(risky, { query: '0', delete_all: '1', echo_text: '1' }, '지우기 표시와 읽기 전용 표시가 없는 도구는 경고한다');
    assert.match(tools[1].text, /주의: 서버가 쓰기나 지우기를 하는 도구라고 표시했습니다/);
    assert.match(tools[2].text, /주의: 서버가 읽기 전용이라고 표시하지 않은 도구입니다/);
    assert.match(tools[0].text, /읽기 전용 표시/);
    assert.match(tools[2].text, /<script>alert\(1\)<\/script>/, '서버의 설명은 글자로만 보인다');
    // 고른 도구마다 "묻지 않고, 클릭 없이, AI 를 거치지 않고" 를 보인다
    const note = (i: number) => tools[i].all((n) => n.className.includes('picked-note'))[0];
    assert.equal(note(0).hidden, true);
    boxes[0].checked = true;
    boxes[0].fire('change');
    assert.equal(note(0).hidden, false);
    assert.match(note(0).text, /이 플러그인 화면은 이 도구를 묻지 않고, 클릭 없이, AI 를 거치지 않고 부를 수 있습니다/);
    assert.equal(canOk(), true);
    host.waiting.shift()!(true);
    assert.deepEqual(host.plain(await pending), { ok: true, data: { rows: [{ id: 1, sql: 'select 1' }] } });
    // 고르지 않은 도구는 창 없이 거절한다
    const refused = host.plain(await host.run(`relayCallFor(documentId, shownInstance, { name: 'Tools', action: 'delete_all', input: {} })`)) as { error: string; reason: string; summary: string };
    assert.deepEqual([refused.error, refused.reason, refused.summary], ['PERMISSION_DENIED', 'tool_not_picked', '사람이 이 플러그인에 도구 delete_all 을 고르지 않았습니다']);
    assert.equal(host.dialogs.length, 1);
    // 띠는 AIC 용이 아니고 가는 곳을 모른다고 적는다
    await host.run('refreshRelayBar()');
    assert.match((host.elements.get('relayBar')!.children[0] as FakeNode).text, /화면이 AIC 용이 아닌 MCP 서버 \[tools-mcp\] 를 쓰고 있으며, 가는 곳은 서버가 밝히지 않았습니다\. 실행 명령: .*mcp-tools-server\.mjs.*의도하지 않았다면 \[끊기\] 를 누르세요\./);
    // 모양이 틀린 부름은 던진다
    await assert.rejects(async () => host.run(`relayCallFor(documentId, shownInstance, { action: 'query' })`), /name 은 manifest 의 requires\.external 에 있는 중개기 항목의 이름이어야 합니다/);
    await assert.rejects(async () => host.run(`relayCallFor(documentId, shownInstance, { name: 'Tools' })`), /action 은 중개기의 action 이름/);
  } finally {
    screen?.close();
    await t.close();
  }
});

test('호스트 화면: 주 화면의 capabilities 는 relay true, 보기는 false 이고 보기의 relayCall 은 던진다. 조작은 relay 표시를 그대로 넘긴다. relay 알림은 띠를 다시 읽는다', () => {
  assert.match(slice('  async capabilities() {\n    if (!documentId)', '  /** 외부 연결의 지금 상태'), /relay: true,/);
  assert.match(slice('  async capabilities() {\n    const inst = viewInstance', '\n};'), /relay: false/);
  assert.match(slice('  /** 보기는 중개기를 부르지 않는다', '  async capabilities() {\n    const inst = viewInstance'), /읽기만 하는 보기입니다\. 중개기를 부르려면 이 인스턴스로 옮깁니다/);
  assert.match(slice('  async applyOperation(req) {', '  /**\n   * 플러그인 화면 안에서 누른 Ctrl+Z'), /typeof req\.relay === 'string' && req\.relay !== '' \? \{ relay: req\.relay \}/);
  assert.match(slice("else if (kind === 'file') refreshFileBand();", "else if (!kind && m)"), /else if \(kind === 'relay'\) refreshRelayBar\(\);/);
  // 띠는 iframe 밖, 호스트 화면의 맨 위쪽에 있다
  const html = fs.readFileSync(new URL('../../packages/host-ui/src/index.html', import.meta.url), 'utf8');
  assert.ok(html.indexOf('<div id="relayBar"') > html.indexOf('</header>') && html.indexOf('<div id="relayBar"') < html.indexOf('<iframe id="view"'));
});
