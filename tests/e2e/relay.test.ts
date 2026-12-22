// 중개기(relay.md)의 호스트 쪽. 코어의 HTTP 입구(GET/POST /api/documents/:doc/relay, GET .../relays, GET .../relay-log)를 실제 HTTP 로 부르고,
// 호스트 화면의 부름과 확인 창과 띠(host.js 조각)를 vm 으로 돌린다. 중개기와 일반 MCP 서버는 tests/fixtures 의 표준 입출력 프로세스다. 실제
// 브라우저로 보는 것은 tests/browser/relay.check.mjs 다.
import { hostLang, koreanHost } from './host-lang.ts';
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

/** vm 의 가짜 DOM 노드. 글자, 속성(data-* 는 dataset 으로도), 자식, hidden, checked, title, 초점, 사건만 다룬다. */
class FakeNode {
  /** 마지막으로 focus() 를 부른 노드. */
  static focused: FakeNode | null = null;
  hidden = false;
  checked = false;
  disabled = false;
  title = '';
  value: string;
  children: Array<FakeNode | string> = [];
  parent: FakeNode | null = null;
  readonly dataset: Record<string, string> = {};
  private attrs = new Map<string, string>();
  private listeners = new Map<string, Array<() => void>>();
  constructor(
    readonly tag: string,
    readonly props: Record<string, unknown> = {},
    children: unknown[] = [],
  ) {
    this.value = String(props.value ?? '');
    if (props.hidden === true) this.hidden = true;
    if (typeof props.title === 'string') this.title = props.title;
    for (const [k, v] of Object.entries(props)) if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] = String(v);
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
  setAttribute(k: string, v: unknown) {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? (this.props[k] === undefined ? null : String(this.props[k]));
  }
  focus() {
    FakeNode.focused = this;
  }
  private adopt(kids: unknown[]): Array<FakeNode | string> {
    return (kids.flat(Infinity) as unknown[])
      .filter((c) => c !== null && c !== undefined && c !== false)
      .map((c) => {
        if (!(c instanceof FakeNode)) return String(c);
        c.parent = this;
        return c;
      });
  }
  replaceChildren(...kids: unknown[]) {
    this.children = this.adopt(kids);
  }
  append(...kids: unknown[]) {
    this.children.push(...this.adopt(kids));
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  get firstChild(): FakeNode | string | undefined {
    return this.children[0];
  }
  set textContent(v: string) {
    this.children = [String(v)];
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

async function hostHarness(t: Awaited<ReturnType<typeof relayCore>>, language: 'ko' | 'en' = 'ko') {
  const code = [
    'let screenGen = 0; let renderTokens = new Map(); let renderedRevs = new Set(); let drawnRev = null; function dropScreenPick() {} function showRecordLinks() {}',
    slice('// 화면의 진행 중인 relayCall', '\n// 화면에서 고르기만 하고 보내지 않은 것'),
    slice('async function api(path, init = {}) {', '\nfunction post(msg)'),
    slice('function refusalText(res) {', '\n/** 저장소의 알림(StorageView'),
    slice('function makerLabel(m) {', '\n/** 소개 화면의 만든 곳 한 줄. */'),
    slice('function sizeText(bytes) {', '\n}\n') + '\n}',
    slice('// ---- 중개기(relay.md) ----', '\nconst METHODS = {'),
    slice('// 중개기 표시(띠), 접은 띠의 위쪽 줄 표시, 머리줄의 기록 버튼', '\nstart();'),
  ].join('\n');
  const dialogs: Array<{ text: string; lines: string[]; opts: Record<string, unknown> }> = [];
  const waiting: Array<(v: boolean) => void> = [];
  const statuses: Array<[string, boolean]> = [];
  const elements = new Map<string, FakeNode>([
    ['relayBar', new FakeNode('div', { hidden: true })],
    ['relayMarks', new FakeNode('span', { hidden: true })],
    ['relayLogOpen', new FakeNode('button', { hidden: true })],
  ]);
  const env = vm.createContext({
    // api 의 다른 작업을 기다리는 표시(host-busy-note.test.ts 에서 본다)
    busyStart: () => null,
    busyEnd: () => undefined,
    ...(language === 'en' ? { ...hostLang('en'), lang: 'en' } : koreanHost()),
    URL,
    URLSearchParams,
    AbortController,
    Date,
    fetch: (p: string, init: RequestInit) => fetch(`${t.core.url}${p}`, init),
    key: t.humanKey,
    documentId: t.documentId,
    shownInstance: t.screen,
    // 접은 띠의 열쇠에 쓰는 작업 목록과 기본 저장소 이름. 목록에 없는 작업이면 저장소는 빈 글이다
    workDocs: [] as Array<{ id: string; storage?: string }>,
    defaultStorageName: () => 'Default',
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

test('호스트 화면: 띠의 [닫기] 는 그 줄을 위쪽 줄의 표시로 접는다. 표시의 등은 호출 중에 켜지고 설명은 띠의 글이며, 누르면 띠를 다시 연다. 새 (저장소, 플러그인, 연결) 조합은 다시 띠로 보인다(rawdev 2026-12-09)', async () => {
  // 코어 없이 띠를 그리는 함수만 부른다. fetch 는 부르지 않는다
  const host = await hostHarness({ core: { url: 'http://127.0.0.1:9' }, humanKey: 'k', documentId: 'doc1', screen: 'i1' } as unknown as Awaited<ReturnType<typeof relayCore>>);
  const env = host.env as unknown as Record<string, any>;
  env.workDocs = [{ id: 'doc1', storage: 'Default' }, { id: 'doc2', storage: '회사' }];
  const bar = host.elements.get('relayBar')!;
  const marks = host.elements.get('relayMarks')!;
  const item = (connection: string, plugins: string[], calling = 0) => ({
    connection,
    kind: connection === 'tools-mcp' ? 'mcp' : 'relay',
    title: connection === 'tools-mcp' ? '' : '사내 DB 중개기',
    maker: null,
    destinations: connection === 'tools-mcp' ? null : [{ name: '사내 SQL Server db01', host: 'db01.example.test' }],
    command: connection === 'tools-mcp' ? 'node tools.mjs' : null,
    screens: plugins.map((plugin, i) => ({ instance: `i${i + 1}`, title: `뷰어 ${i + 1}`, plugin })),
    calling,
    startedAt: '2026-12-09T00:00:00.000Z',
  });
  const render = (...items: unknown[]) => env.renderRelayBar(items, 2);
  const nodes = (n: FakeNode) => n.children.filter((c): c is FakeNode => c instanceof FakeNode);
  const lineOf = (c: string) => nodes(bar).find((x) => x.dataset.relay === c);
  const markOf = (c: string) => nodes(marks).find((x) => x.dataset.relayMark === c);
  const closeOf = (c: string) => lineOf(c)!.all((n) => n.props['data-relay-close'] === c)[0];

  render(item('company-db', ['aic.story']));
  assert.deepEqual([bar.hidden, marks.hidden], [false, true]);
  const sentence = lineOf('company-db')!.all((n) => n.className === 'text')[0].text;
  assert.match(sentence, /^\[뷰어 1\] 화면이 \[사내 DB 중개기\] 를 통해 \[사내 SQL Server db01 \(db01\.example\.test\)\] 와 데이터를 주고받고 있습니다/);
  assert.deepEqual(lineOf('company-db')!.all((n) => n.tag === 'button').map((b) => b.text), ['기록', '끊기', '닫기'], '[기록] 과 [끊기] 는 그대로 있고 [닫기] 가 더해진다');
  assert.equal(closeOf('company-db').title, '이 띠를 위쪽 줄의 작은 표시로 접습니다. 표시를 누르면 다시 엽니다');

  // [닫기]: 띠는 숨고 위쪽 줄에 이름과 등 하나가 외부 연결 표시와 같은 모양으로 나온다. 초점은 표시로 간다
  closeOf('company-db').fire('click');
  assert.deepEqual([bar.hidden, marks.hidden], [true, false]);
  const mark = markOf('company-db')!;
  assert.equal(mark.tag, 'button');
  assert.equal(mark.className, 'link-light');
  assert.equal((mark.firstChild as FakeNode).text, '사내 DB 중개기', '이름은 중개기의 이름이다');
  assert.equal(mark.dataset.talking, 'false');
  assert.equal(mark.title, `${sentence}\n누르면 띠를 다시 엽니다`, '설명은 띠의 글 그대로다');
  assert.equal(mark.getAttribute('aria-label'), '사내 DB 중개기: 중개기 연결됨');
  assert.equal(FakeNode.focused, mark);
  assert.equal(host.elements.get('relayLogOpen')!.hidden, false, '접어도 기록 버튼은 그대로다');

  // 호출 중에는 등이 켜지고 띠는 접힌 채다. 마우스를 올린 설명이 사라지지 않게 같은 버튼을 두고 속성만 바꾼다
  render(item('company-db', ['aic.story'], 1));
  assert.equal(markOf('company-db'), mark);
  assert.equal(mark.dataset.talking, 'true');
  assert.equal(mark.getAttribute('aria-label'), '사내 DB 중개기: 중개기로 주고받는 중');
  assert.equal(bar.hidden, true);
  render(item('company-db', ['aic.story']));
  assert.equal(mark.dataset.talking, 'false');

  // 다른 연결은 제 띠로 보이고, 이름이 없으면(일반 MCP 서버의 title 이 없음) 표시의 이름은 연결 이름이다
  render(item('company-db', ['aic.story']), item('tools-mcp', ['aic.story']));
  assert.deepEqual(nodes(bar).map((x) => x.dataset.relay), ['tools-mcp']);
  assert.deepEqual(nodes(marks).map((x) => x.dataset.relayMark), ['company-db']);
  closeOf('tools-mcp').fire('click');
  assert.deepEqual(nodes(marks).map((x) => x.dataset.relayMark), ['company-db', 'tools-mcp']);
  assert.equal((markOf('tools-mcp')!.firstChild as FakeNode).text, 'tools-mcp');
  assert.match(markOf('tools-mcp')!.title, /^\[뷰어 1\] 화면이 AIC 용이 아닌 MCP 서버 \[tools-mcp\] 를 쓰고 있으며/);

  // 같은 연결을 다른 플러그인의 화면이 쓰기 시작하면 새 조합이라 다시 띠로 보인다
  render(item('company-db', ['aic.story', 'rawdev.viewer']));
  assert.deepEqual([bar.hidden, marks.hidden], [false, true]);
  closeOf('company-db').fire('click');
  render(item('company-db', ['rawdev.viewer']));
  assert.deepEqual([bar.hidden, marks.hidden], [true, false], '접은 조합만 남으면 접힌 채다');
  // 다른 저장소의 작업은 새 조합이다
  env.documentId = 'doc2';
  render(item('company-db', ['aic.story']));
  assert.deepEqual([bar.hidden, marks.hidden], [false, true]);
  env.documentId = 'doc1';
  render(item('company-db', ['aic.story']));
  assert.deepEqual([bar.hidden, marks.hidden], [true, false]);

  // 표시를 누르면 띠를 다시 열고 초점은 그 줄의 [닫기] 로 간다. 다시 그려도 열린 채다
  markOf('company-db')!.fire('click');
  assert.deepEqual([bar.hidden, marks.hidden], [false, true]);
  assert.equal(FakeNode.focused, closeOf('company-db'));
  render(item('company-db', ['aic.story'], 1));
  assert.equal(lineOf('company-db')!.className, 'relay-line busy');
  assert.equal(marks.hidden, true);

  // 줄이 사라지면(프로세스가 끝남, 작업을 바꿈) 표시도 사라진다
  closeOf('company-db').fire('click');
  render();
  assert.deepEqual([bar.hidden, marks.hidden, marks.children.length], [true, true, 0]);

  // 플러그인 화면이 부르는 호스트 부름에는 띠를 접거나 여는 것이 없다. 표시는 iframe 밖 위쪽 줄에 있고 외부 연결 표시 바로 왼쪽이다
  assert.doesNotMatch(slice('const METHODS = {', '\n};\n'), /relayFolded|foldRelay|unfoldRelay|relayMarks|relayShown/);
  const html = fs.readFileSync(new URL('../../packages/host-ui/src/index.html', import.meta.url), 'utf8');
  assert.match(html, /<span id="relayMarks" class="link-lights" role="group" aria-label="접은 중개기 표시" hidden><\/span>\s*<!--[^>]*-->\s*<span id="linkLights"/);
  assert.ok(html.indexOf('<span id="relayMarks"') < html.indexOf('</header>'));
});

test('호스트 화면: 영어 화면의 [닫기] 와 접은 표시의 글은 영어다', async () => {
  const host = await hostHarness({ core: { url: 'http://127.0.0.1:9' }, humanKey: 'k', documentId: 'doc1', screen: 'i1' } as unknown as Awaited<ReturnType<typeof relayCore>>, 'en');
  const env = host.env as unknown as Record<string, any>;
  const item = { connection: 'company-db', kind: 'relay', title: 'Company DB relay', maker: null, destinations: [{ name: 'SQL Server db01' }], command: null, screens: [{ instance: 'i1', title: 'Viewer', plugin: 'aic.story' }], calling: 1, startedAt: '2026-12-09T00:00:00.000Z' };
  env.renderRelayBar([item], 1);
  const bar = host.elements.get('relayBar')!;
  const close = bar.all((n) => n.props['data-relay-close'] === 'company-db')[0];
  assert.equal(close.text, 'Close');
  assert.equal(close.title, 'Folds this relay bar into a small mark at the top. Click the mark to open it again');
  close.fire('click');
  const mark = host.elements.get('relayMarks')!.children[0] as FakeNode;
  assert.equal(mark.getAttribute('aria-label'), 'Company DB relay: exchanging data through the relay');
  assert.equal(mark.title, 'The [Viewer] screen is exchanging data with [SQL Server db01] through [Company DB relay]. If you did not intend this, press [Disconnect].\nClick to open the relay bar again');
  env.renderRelayBar([{ ...item, calling: 0 }], 1);
  assert.equal(mark.getAttribute('aria-label'), 'Company DB relay: relay connected');
  assert.deepEqual(env.warnings, [], '영어 사전에 빠진 글이 없다');
});

/** 띠 읽기의 가짜 코어. 화면이 보낸 GET /relays 를 모아 두고 시험이 하나씩 답한다. deaf 면 끊어도 요청이 끝나지 않는다. */
async function barHost(deaf = false) {
  const host = await hostHarness({ core: { url: 'http://127.0.0.1:9' }, humanKey: 'k', documentId: 'doc1', screen: 'i1' } as unknown as Awaited<ReturnType<typeof relayCore>>);
  const env = host.env as unknown as Record<string, any>;
  const asked: Array<{ doc: string; aborted: () => boolean; answer: (title: string, logCount?: number) => void; fail: () => void }> = [];
  let live = 0;
  let most = 0;
  env.fetch = (p: string, init: RequestInit) =>
    new Promise((resolve, reject) => {
      const doc = /^\/api\/documents\/([^/]+)\/relays$/.exec(p)?.[1];
      assert.ok(doc, p);
      live += 1;
      most = Math.max(most, live);
      let open = true;
      const end = (then: () => void) => {
        if (!open) return;
        open = false;
        live -= 1;
        then();
      };
      if (!deaf) init.signal?.addEventListener('abort', () => end(() => reject(new Error('aborted'))));
      const item = (title: string) => ({ connection: 'company-db', kind: 'relay', title, maker: null, destinations: [], command: null, screens: [{ instance: 'i1', title: '뷰어', plugin: 'aic.story' }], calling: 0, startedAt: '2026-12-22T00:00:00.000Z' });
      asked.push({
        doc,
        aborted: () => init.signal?.aborted === true,
        answer: (title, logCount = 1) => end(() => resolve({ ok: true, status: 200, json: async () => ({ ok: true, relays: title ? [item(title)] : [], logCount }) })),
        fail: () => end(() => reject(new Error('Failed to fetch'))),
      });
    });
  const bar = host.elements.get('relayBar')!;
  const settle = () => new Promise((r) => setTimeout(r, 5));
  return { env, asked, most: () => most, settle, refresh: (restart?: boolean) => env.refreshRelayBar(restart) as Promise<void>, shown: () => (bar.hidden ? '' : (/\[(중개기 [^\]]+)\]/.exec(bar.text)?.[1] ?? bar.text)), logHidden: () => host.elements.get('relayLogOpen')!.hidden };
}

test('호스트 화면: 띠 읽기는 한 번에 하나만 보낸다. 읽는 사이의 알림은 몇 번이든 끝난 뒤 한 번만 다시 읽고, 마지막 알림 뒤의 상태를 그린다(rawdev 2026-12-22)', async () => {
  const b = await barHost();
  const first = b.refresh();
  // 첫 요청이 도는 동안 알림이 거듭 온다
  const later = Array.from({ length: 50 }, () => b.refresh());
  await b.settle();
  assert.equal(b.asked.length, 1, '앞의 요청이 끝나기 전에는 더 보내지 않는다');
  let waited = false;
  void later[49].then(() => (waited = true));
  b.asked[0].answer('중개기 앞');
  await b.settle();
  assert.equal(b.shown(), '중개기 앞');
  assert.equal(b.asked.length, 2, '끝난 뒤 한 번 다시 읽는다');
  assert.equal(waited, false, '기다리는 쪽은 부른 뒤에 보낸 요청의 답까지 기다린다');
  b.asked[1].answer('중개기 뒤');
  await Promise.all([first, ...later]);
  assert.equal(b.shown(), '중개기 뒤', '마지막 상태가 보인다');
  assert.deepEqual([b.asked.length, b.most()], [2, 1], '요청은 모두 둘이고 한 번에 하나였다');
  // 다시 읽는 사이에 온 알림도 잃지 않는다
  void b.refresh();
  void b.refresh();
  b.asked[2].answer('중개기 가');
  await b.settle();
  const last = b.refresh();
  b.asked[3].answer('중개기 나');
  await b.settle();
  b.asked[4].answer('', 0);
  await last;
  assert.deepEqual([b.shown(), b.logHidden(), b.asked.length, b.most()], ['', true, 5, 1]);
});

test('호스트 화면: 띠를 읽는 사이 작업이 바뀌면 앞 요청이 끝나지 않아도 새 작업의 것을 바로 읽고, 앞 작업의 답은 그리지 않는다. 작업이 없으면 바로 비운다(rawdev 2026-12-22)', async () => {
  for (const deaf of [false, true]) {
    const b = await barHost(deaf);
    const old = b.refresh();
    void b.refresh();
    b.env.documentId = 'doc2';
    const now = b.refresh();
    assert.deepEqual(b.asked.map((a) => [a.doc, a.aborted()]), [['doc1', true], ['doc2', false]], '앞 요청을 끊고 기다리지 않는다');
    if (!deaf) assert.equal(b.most(), 1);
    b.asked[1].answer('중개기 새 작업');
    await now;
    assert.equal(b.shown(), '중개기 새 작업');
    b.asked[0].answer('중개기 옛 작업');
    await old;
    assert.equal(b.shown(), '중개기 새 작업', '늦게 온 앞 작업의 답은 그리지 않는다');
    assert.equal(b.asked.length, 2, '앞 작업의 것은 다시 읽지 않는다');
    // 작업이 없어지면 진행 중인 요청을 기다리지 않는다
    void b.refresh();
    b.env.documentId = null;
    const none = b.refresh();
    assert.deepEqual([b.shown(), b.logHidden(), b.asked[2].aborted()], ['', true, true]);
    await none;
    b.asked[2].answer('중개기 늦은 답');
    await b.settle();
    assert.deepEqual([b.shown(), b.asked.length], ['', 3]);
  }
  // 작업을 열 때(openDocument)도 앞 작업의 읽기를 버리고 비운다
  assert.match(slice('async function openDocument(doc) {', '  renderLinkLights();'), /dropRelayBarRun\(\);\n  renderRelayBar\(\[\], 0\);/);
});

test('호스트 화면: 띠 읽기가 실패해도 다음 알림은 다시 읽고, 알림 연결을 다시 이으면 답이 오지 않는 요청을 기다리지 않는다(rawdev 2026-12-22)', async () => {
  const b = await barHost(true);
  const failed = b.refresh();
  const during = b.refresh();
  b.asked[0].fail();
  await b.settle();
  assert.deepEqual([b.shown(), b.asked.length], ['', 2], '읽지 못하면 비우고, 그 사이의 알림은 다시 읽는다');
  b.asked[1].fail();
  await Promise.all([failed, during]);
  const next = b.refresh();
  assert.equal(b.asked.length, 3, '실패한 뒤의 부름은 새로 읽는다');
  b.asked[2].answer('중개기 회복');
  await next;
  assert.equal(b.shown(), '중개기 회복');
  // 끊긴 연결로 보낸 요청은 답이 오지 않는다. 다시 이은 뒤의 읽기는 새로 보내고, 앞의 것을 기다리던 쪽도 새 답을 받는다
  const stuck = b.refresh();
  const again = b.refresh(true);
  assert.deepEqual([b.asked.length, b.asked[3].aborted()], [5, true]);
  b.asked[4].answer('중개기 다시 이음');
  await again;
  b.asked[3].answer('중개기 늦은 답');
  await stuck;
  assert.equal(b.shown(), '중개기 다시 이음');
  assert.match(slice('async function listen(doc) {', '      const reader = res.body.getReader();'), /refreshRelayBar\(true\);/);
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
