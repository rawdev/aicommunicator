// 작업 시작(032 35절, rawdev 2026-11-25). AI 의 start_work 가 사람의 화면을 열려 있지 않을 때만 열고 대화창마다 깨우는 방법을 주는 것,
// 처음 화면이 읽는 GET /api/home(작업의 종류와 자주 쓰는 종류의 차례), 작업 하나 내보내기 GET /api/documents/<id>/export(?bundle=1 이면 zip 묶음), 요청으로 끄는
// POST /api/stop 을 본다. 화면을 여는 일과 Codex 를 깨우는 명령은 가짜로 바꿔 넣는다. 플러그인의 대표 아이콘은 036 16절의 시험이 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_GUIDE } from '../../packages/core/src/mcp/tool-guide.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage } from '../../packages/core/src/index.ts';
import { startCoreServer } from '../../packages/core/src/host/server.ts';
import { listZip, readZipEntry } from '../../packages/core/src/store/bundle.ts';
import { codexServerDownText, codexWatchNextStep, CORE_LOG_NOTE, coreLogFor, GUIDE_CLIENTS, START_LINE, startPrompt, wakeFor, type SessionHooks } from '../../packages/core/src/host/start-guide.ts';
import { GUIDE, watchGuideText } from '../../packages/core/src/mcp/mcp.ts';
import type { LoadedPlugin } from '../../packages/core/src/runner/runner.ts';
import { runner, story } from '../conformance/helpers.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tree = runner.load(path.join(root, 'packages/plugin-tree'));
const WATCH = '"/usr/bin/node" "/opt/aic/bin/aic.js" "watch" "--port" "4400"';
const THREAD = '0195A1B2-C3D4-7E5F-8A9B-0C1D2E3F4A5B';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aic-work-start-'));

test('사람이 AI 에게 보낼 글은 대화창과 상관없이 한 줄이고 start_work 를 가리킨다', () => {
  for (const c of GUIDE_CLIENTS) assert.equal(startPrompt({ background: c.background, codexWatch: c.codexWatch, watchCommand: WATCH }), START_LINE);
  assert.equal(startPrompt(), START_LINE);
  assert.match(START_LINE, /start_work/);
  assert.ok(!START_LINE.includes('\n'));
  assert.doesNotMatch(START_LINE, /[—·]/);
});

test('Codex watcher 가 깨우지 못할 때의 다음 할 일: 점검 명령, 다시 start_work, 그동안 read_selection. 공유 서버를 켜지 못하면 AIC 를 다시 켜라고 한다(rawdev 2026-12-08)', () => {
  const thread = THREAD.toLowerCase();
  assert.equal(
    codexWatchNextStep(thread, 'win32'),
    `Next: run aic watch --check-codex --thread ${thread} in PowerShell from the Start menu to see what is wrong (an AI in Codex asks the person to, or runs it outside the sandbox through Codex's approval); it also asks AIC to start the Codex shared server if it is not running. Then call start_work again with codex_thread. Until then, the AI reads what the person sends from the screen with read_selection when the person says so.`,
  );
  assert.match(codexWatchNextStep(thread, 'linux'), /--thread \S+ in a terminal outside Codex to see/);
  assert.equal(
    codexServerDownText('Codex was not found. AIC and Claude watch remain available.', 'win32'),
    'The Codex shared server is not running and AIC could not start it: Codex was not found. AIC and Claude watch remain available. Restart AIC (aic stop, then aic open in PowerShell from the Start menu), then call start_work again with codex_thread. Until then, the AI reads what the person sends from the screen with read_selection when the person says so.',
  );
  assert.match(codexServerDownText('connection refused (os error 10061)', 'win32'), /could not start it: connection refused \(os error 10061\)\. Restart AIC/);
  assert.match(codexServerDownText('  ', 'win32'), /could not start it: no reason was given\. Restart/);
  for (const text of [codexWatchNextStep(thread), codexServerDownText('x')]) assert.doesNotMatch(text, /[—·]/);
});

test('대화창을 깨우는 방법: Claude Code 는 백그라운드 명령, Codex 는 대화 번호를 받아 코어가 켜는 지켜보기, 그 밖은 없다', () => {
  const code = wakeFor({ client: 'claude-code', watchCommand: WATCH });
  assert.deepEqual([code.how, code.ready, code.command], ['background_command', false, WATCH]);
  assert.match(code.note, /Start the command above in the background now/);
  // aic watch 는 작업 하나를 지켜본다(rawdev 2026-12-07). --document 없이 켜면 사람이 화면에서 마지막으로 연 작업을 고르고 그 작업에 머문다.
  // 다시 켤 때는 적힌 작업이나 도구를 부르는 작업을 --document 로 붙인다(rawdev 2026-12-09)
  assert.match(code.note, /When it ends, do what is needed, then start it again with --document and the work id it printed, or the id of the work you call tools on\./);
  assert.match(code.note, /Without --document it picks the work the person opened last on the screen \(or the only work\) and stays on it\.$/);
  // 작업마다 하나씩 켜라는 말은 안내문의 watch 글에 있어 되풀이하지 않는다(2026-12-10)
  assert.doesNotMatch(code.note, /start one for each work/);
  assert.match(watchGuideText(WATCH), /one for each work you work in, with --document <work id>/);
  assert.equal(wakeFor({ client: 'claude-code', watchCommand: null }).how, 'none', 'aic 로 켜지 않은 코어는 명령이 없다');

  // Codex: 대화 번호가 없으면 넣어 다시 부르라고 하고, 모양이 틀리면 알린다
  const calls: string[] = [];
  const hook = (thread: string) => (calls.push(thread), { started: true, ready: true });
  const noThread = wakeFor({ client: 'codex', watchCommand: WATCH, codexWatch: hook });
  assert.deepEqual([noThread.how, noThread.ready], ['codex_watch', false]);
  assert.match(noThread.note, /CODEX_THREAD_ID/);
  assert.match(wakeFor({ client: 'codex', codexThread: 'abc', codexWatch: hook }).note, /does not have the shape of a conversation UUID/);
  assert.deepEqual(calls, [], '대화 번호가 맞지 않으면 켜지 않는다');
  const started = wakeFor({ client: 'codex', codexThread: THREAD, codexWatch: hook });
  assert.deepEqual([started.how, started.ready], ['codex_watch', true]);
  assert.deepEqual(calls, [THREAD.toLowerCase()]);
  assert.match(wakeFor({ client: 'codex', codexThread: THREAD, codexWatch: () => ({ started: false, already: true, ready: true }) }).note, /is already running/);
  const failed = wakeFor({ client: 'codex', codexThread: THREAD, codexWatch: () => ({ started: false, note: '명령이 없다' }) });
  assert.equal(failed.ready, false);
  assert.match(failed.note, /Could not start aic watch --thread: 명령이 없다/);
  // 까닭의 글이 없으면 다음 할 일을 여기서 붙인다(rawdev 2026-12-08). 코어(app.ts)가 주는 글에는 이미 붙어 있다
  const bare = wakeFor({ client: 'codex', codexThread: THREAD, codexWatch: () => ({ started: false }) });
  assert.equal(bare.note, `Could not start aic watch --thread. ${codexWatchNextStep(THREAD.toLowerCase())}`);
  const checking = wakeFor({ client: 'codex', codexThread: THREAD, codexWatch: () => ({ started: true, ready: false, note: 'Checking the connection' }) });
  assert.equal(checking.ready, false, '프로세스 spawn만으로 전달 준비 완료가 아니다');
  assert.equal(checking.note, 'Checking the connection');
  // 코어가 스스로 켜지 못하면 사람이 켤 명령을 준다
  const manual = wakeFor({ client: 'codex', codexThread: THREAD, watchCommand: WATCH });
  assert.equal(manual.command, `"/usr/bin/node" "/opt/aic/bin/aic.js" "watch" --thread ${THREAD} "--port" "4400"`);
  assert.match(manual.note, /the person starts it in a terminal outside this chat/);

  for (const client of ['claude-desktop', 'gemini-cli', 'other'] as const) assert.deepEqual([wakeFor({ client, watchCommand: WATCH }).how, wakeFor({ client, watchCommand: WATCH }).ready], ['none', false]);
});

async function core(opts: { watchCommand?: string; session?: SessionHooks; requestStop?: () => void; openFolder?: (folder: string) => boolean; plugins?: Map<string, LoadedPlugin>; version?: string | null } = {}) {
  const dir = tmp();
  const storage = await openStorage(`sqlite:${path.join(dir, 'aic.sqlite')}`);
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  const aiKey = await auth.issue(AI_ID);
  const humanKey = await auth.issue(HUMAN_ID);
  const plugins = opts.plugins ?? new Map([[story.manifest.id, story], [tree.manifest.id, tree]]);
  const { plugins: _p, ...rest } = opts;
  const server = await startCoreServer({ engine: new Engine(storage, runner, plugins), auth, plugins, port: 0, ...rest });
  const call = (p: string, key = humanKey, init: RequestInit = {}) => fetch(`${server.url}${p}`, { ...init, headers: { authorization: `Bearer ${key}`, ...(init.headers ?? {}) } });
  const json = async (p: string, key = humanKey, init: RequestInit = {}) => (await (await call(p, key, init)).json()) as Record<string, any>;
  const post = (p: string, body: unknown, key = humanKey) => json(p, key, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const connect = async (key: string) => {
    const client = new Client({ name: 'work-start-test', version: '1.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    return client;
  };
  /** 화면이나 aic watch 처럼 작업에 매이지 않는 알림 연결을 연다. 돌려준 함수로 닫는다. */
  const listen = async (key: string) => {
    const ctl = new AbortController();
    const res = await fetch(`${server.url}/api/events`, { headers: { authorization: `Bearer ${key}` }, signal: ctl.signal });
    const reader = res.body!.getReader();
    await reader.read();
    return async () => {
      ctl.abort();
      await reader.read().catch(() => undefined);
      await new Promise((r) => setTimeout(r, 100));
    };
  };
  return {
    server,
    aiKey,
    humanKey,
    call,
    json,
    post,
    connect,
    listen,
    storage,
    close: async () => {
      await server.close();
      await storage.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

const startWork = async (client: Client, args: Record<string, unknown>) => {
  const r = (await client.callTool({ name: 'start_work', arguments: args })) as { isError?: boolean; content: { text: string }[] };
  assert.ok(!r.isError, r.content[0]?.text);
  return JSON.parse(r.content[0].text) as { ok: boolean; screen: string; screen_note: string; wake: { how: string; ready: boolean; command?: string; note: string }; next: string };
};

test('start_work: 사람의 화면이 열려 있지 않을 때만 열고, aic watch 의 연결은 화면으로 보지 않는다', async () => {
  const opened: number[] = [];
  const watched: Array<[string, number]> = [];
  const c = await core({
    watchCommand: WATCH,
    session: { openScreen: (port) => (opened.push(port), true), codexWatch: (thread, port) => (watched.push([thread, port]), { started: true, ready: true }) },
  });
  try {
    const ai = await c.connect(c.aiKey);
    assert.ok((await ai.listTools()).tools.some((t) => t.name === 'start_work'));
    const first = await startWork(ai, { client: 'claude-code' });
    assert.deepEqual([first.ok, first.screen], [true, 'opened']);
    assert.deepEqual(opened, [c.server.port], '실제로 연 포트로 화면을 연다');
    assert.deepEqual([first.wake.how, first.wake.command], ['background_command', WATCH]);
    assert.match(first.next, /list_documents/);

    // AI 키의 알림 연결(aic watch)이 있어도 사람의 화면은 아니다
    const closeWatch = await c.listen(c.aiKey);
    assert.equal((await startWork(ai, { client: 'claude-code' })).screen, 'opened');
    assert.equal(opened.length, 2);
    // 사람의 화면이 열려 있으면 새로 열지 않는다
    const closeScreen = await c.listen(c.humanKey);
    assert.equal((await startWork(ai, { client: 'claude-code' })).screen, 'already_open');
    assert.equal(opened.length, 2);
    await closeScreen();
    assert.equal((await startWork(ai, { client: 'claude-code' })).screen, 'opened', '화면을 닫으면 다시 연다');
    assert.equal(opened.length, 3);
    await closeWatch();

    // Codex 는 대화 번호를 넣어 다시 부르면 코어가 지켜보기를 켠다
    const ask = await startWork(ai, { client: 'codex' });
    assert.equal(ask.wake.ready, false);
    assert.match(ask.wake.note, /CODEX_THREAD_ID/);
    assert.deepEqual(watched, []);
    const codex = await startWork(ai, { client: 'codex', codex_thread: THREAD });
    assert.deepEqual([codex.wake.how, codex.wake.ready], ['codex_watch', true]);
    assert.deepEqual(watched, [[THREAD.toLowerCase(), c.server.port]]);
    assert.equal((await startWork(ai, { client: 'claude-desktop' })).wake.how, 'none');
    await ai.close();
  } finally {
    await c.close();
  }

  // 화면을 여는 방법을 주지 않은 코어(시험, 화면이 없는 컴퓨터)는 열지 않고 그렇다고 알린다
  const plain = await core();
  try {
    const ai = await plain.connect(plain.aiKey);
    const r = await startWork(ai, { client: 'claude-code' });
    assert.equal(r.screen, 'not_opened');
    assert.match(r.screen_note, /aic open/);
    assert.equal(r.wake.how, 'none');
    await ai.close();
  } finally {
    await plain.close();
  }
});

test('start_work 의 open_on_screen: 사람이 화면에서 연 작업을 마지막으로 연 것부터 싣고 먼저 읽으라고 한다. 연 작업이 없으면 싣지 않는다(rawdev 2026-12-07)', async () => {
  // Codex 에서 "aic 시작" 을 했는데 AI 가 아무 작업도 읽지 않아 그 대화의 watch 가 사람이 보던 작업을 지켜보지 않았다
  const c = await core();
  const screens: AbortController[] = [];
  /** 사람의 화면이 그 작업을 연 것처럼 사람 키로 작업의 알림 연결을 연다. */
  const openScreen = async (doc: string) => {
    const ctl = new AbortController();
    const res = await fetch(`${c.server.url}/api/documents/${doc}/events`, { headers: { authorization: `Bearer ${c.humanKey}` }, signal: ctl.signal });
    const reader = res.body!.getReader();
    await reader.read();
    void (async () => {
      for (;;) if ((await reader.read()).done) return;
    })().catch(() => undefined);
    screens.push(ctl);
    return ctl;
  };
  type Open = { works: Array<{ id: string; title: string }>; note: string };
  try {
    const a = (await c.post('/api/documents', { title: '첫 작업', plugin: story.manifest.id })).documentId as string;
    const b = (await c.post('/api/documents', { title: '둘째 작업', plugin: story.manifest.id })).documentId as string;
    const ai = await c.connect(c.aiKey);
    const tool = (await ai.listTools()).tools.find((t) => t.name === 'start_work');
    assert.ok(tool);
    // 도구 설명은 짧고 온전한 규칙은 read_tool_guide 의 도구 절에 있다(rawdev 2026-12-19)
    assert.match(TOOL_GUIDE.start_work, /open_on_screen lists them \(id and title, most recently opened first\)/);

    // 연 작업이 없으면 칸이 없다
    assert.equal('open_on_screen' in (await startWork(ai, { client: 'claude-code' })), false);

    // 하나
    await openScreen(b);
    const one = ((await startWork(ai, { client: 'claude-code' })) as unknown as { open_on_screen: Open }).open_on_screen;
    assert.deepEqual(one.works, [{ id: b, title: '둘째 작업' }]);
    assert.equal(one.note, `The person has work ${b} "둘째 작업" open on the screen now. Unless the person asks for another work, continue in this work, and read it first as in Work order (describe_document when you first open it in this conversation, then read_changes and read_concept).`);

    // 둘이면 마지막으로 연 것이 앞이다. Codex 면 그 대화의 watch 가 따라간다는 까닭을 붙인다
    await openScreen(a);
    const two = ((await startWork(ai, { client: 'codex' })) as unknown as { open_on_screen: Open }).open_on_screen;
    assert.deepEqual(two.works.map((w) => w.id), [a, b]);
    assert.match(two.note, /^The person has 2 works open on the screen now, most recently opened first\. Unless the person asks for another work, continue in the first one, and read it first/);
    assert.match(two.note, /, so that the watcher of this conversation follows it\.$/);
    assert.doesNotMatch(two.note, /[—·]/);

    // 닫으면 빠진다
    screens[1].abort();
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(((await startWork(ai, { client: 'claude-code' })) as unknown as { open_on_screen: Open }).open_on_screen.works.map((w) => w.id), [b]);
    await ai.close();
  } finally {
    for (const s of screens) s.abort();
    await c.close();
  }
});

test('/api/watch-focus: 대화의 AI 가 작업 도구를 부르기 전에는 사람이 화면에서 마지막으로 연 작업(from: screen)이고, 부른 뒤에는 그 작업(from: ai)이 먼저다(rawdev 2026-12-07)', async () => {
  const c = await core();
  const screens: AbortController[] = [];
  const openScreen = async (doc: string) => {
    const ctl = new AbortController();
    const res = await fetch(`${c.server.url}/api/documents/${doc}/events`, { headers: { authorization: `Bearer ${c.humanKey}` }, signal: ctl.signal });
    const reader = res.body!.getReader();
    await reader.read();
    void (async () => {
      for (;;) if ((await reader.read()).done) return;
    })().catch(() => undefined);
    screens.push(ctl);
  };
  // aic watch 처럼 AI 키로 작업의 알림 연결과 작업에 매이지 않는 연결을 열어 focus 알림을 모은다
  const collect = async (p: string) => {
    const ctl = new AbortController();
    const res = await fetch(`${c.server.url}${p}`, { headers: { authorization: `Bearer ${c.aiKey}` }, signal: ctl.signal });
    const reader = res.body!.getReader();
    const state = { text: '' };
    void (async () => {
      const dec = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        state.text += dec.decode(value);
      }
    })().catch(() => undefined);
    screens.push(ctl);
    return state;
  };
  const focusOf = async (thread?: string) => c.json(`/api/watch-focus${thread ? `?thread=${thread}` : ''}`, c.aiKey);
  try {
    const a = (await c.post('/api/documents', { title: '첫 작업', plugin: story.manifest.id })).documentId as string;
    const b = (await c.post('/api/documents', { title: '둘째 작업', plugin: story.manifest.id })).documentId as string;
    assert.deepEqual(await focusOf(THREAD), { ok: true, document: null, from: null });
    const onDoc = await collect(`/api/documents/${a}/events`);
    const global = await collect('/api/events');
    await openScreen(b);
    // 사람의 화면이 바뀐 것은 data 가 screen 인 focus 알림으로 작업에 매이지 않는 연결에 간다. 작업의 알림 연결에는 보내지 않는다(rawdev 2026-12-09).
    // 작업을 가진 watch 는 화면을 따라 옮기지 않기 때문이다
    for (let i = 0; i < 50 && !global.text.includes('event: focus\ndata: screen'); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(global.text.includes('event: focus\ndata: screen\n\n'), global.text);
    assert.ok(!onDoc.text.includes('event: focus'), onDoc.text);
    assert.deepEqual(await focusOf(THREAD), { ok: true, document: b, from: 'screen' });
    assert.deepEqual(await focusOf(), { ok: true, document: b, from: 'screen' }, '대화 번호 없이(--document 없이 켠 aic watch) 읽어도 같다');

    // AI 키의 알림 연결(aic watch)은 사람의 화면이 아니다
    assert.deepEqual(await focusOf(), { ok: true, document: b, from: 'screen' });

    // 그 대화의 AI 가 a 의 도구를 부르면 a 가 먼저다. 그 뒤 사람이 b 를 다시 열어도 바뀌지 않는다
    const ai = await c.connect(c.aiKey);
    await startWork(ai, { client: 'codex', codex_thread: THREAD });
    await ai.callTool({ name: 'read_concept', arguments: { document: a } });
    assert.deepEqual(await focusOf(THREAD), { ok: true, document: a, from: 'ai' });
    await openScreen(b);
    assert.deepEqual(await focusOf(THREAD), { ok: true, document: a, from: 'ai' });
    assert.deepEqual(await focusOf(), { ok: true, document: b, from: 'screen' });
    await ai.close();
  } finally {
    for (const s of screens) s.abort();
    await c.close();
  }
});

test('core_log 의 읽는 명령: Windows 는 PowerShell 의 Get-Content, 그 밖은 tail 이고, 셸이 푸는 글자가 든 경로는 작은따옴표로 감싼다', () => {
  const win = coreLogFor('C:\\Users\\a b\\AppData\\Local\\aic\\core.log', 'win32');
  assert.deepEqual(win, { path: 'C:\\Users\\a b\\AppData\\Local\\aic\\core.log', read_command: 'Get-Content "C:\\Users\\a b\\AppData\\Local\\aic\\core.log" -Tail 40 -Encoding UTF8', note: CORE_LOG_NOTE });
  assert.equal(coreLogFor('/home/a b/.aic/core.log', 'linux').read_command, 'tail -n 40 "/home/a b/.aic/core.log"');
  assert.equal(coreLogFor('/Users/a/.aic/core.log', 'darwin').read_command, 'tail -n 40 "/Users/a/.aic/core.log"');
  // 큰따옴표 안에서 풀리는 글자가 있으면 그대로 읽히는 작은따옴표로 감싼다
  assert.equal(coreLogFor("C:\\a$b\\it's\\core.log", 'win32').read_command, "Get-Content 'C:\\a$b\\it''s\\core.log' -Tail 40 -Encoding UTF8");
  assert.equal(coreLogFor("/srv/$HOME/it's/core.log", 'linux').read_command, "tail -n 40 '/srv/$HOME/it'\\''s/core.log'");
  // AI 가 사람에게 무엇을 알리고, 무엇을 옮기지 않는지
  assert.match(CORE_LOG_NOTE, /Failed to fetch/);
  assert.match(CORE_LOG_NOTE, /run read_command and tell the person/);
  assert.match(CORE_LOG_NOTE, /Do not paste anything that looks like a connection ID, a password or a connection string/);
  assert.doesNotMatch(CORE_LOG_NOTE, /[—·]/);
  // start_work 의 설명과 core_log 의 note 가 같은 말을 하므로 안내문에서 뺐다(draft_guide_split.md 2.3절 When you start 4번)
  assert.ok(!GUIDE.includes('core_log'));
});

test('start_work 의 core_log: 기록 파일을 준 코어(aic 가 뒤에서 켠 것)만 싣고, 주지 않은 코어는 싣지 않는다', async () => {
  const file = path.join(os.tmpdir(), 'aic-work-start-log', 'core.log');
  const logged = await core({ session: { coreLog: file } });
  try {
    const ai = await logged.connect(logged.aiKey);
    const tool = (await ai.listTools()).tools.find((t) => t.name === 'start_work');
    // 무엇을 할지는 core_log 의 note 에 있고, 설명에는 그 칸이 있을 때만 온다는 것만 있다(2026-12-10)
    assert.match(tool?.description ?? '', /Follow the notes in the answer\./);
    assert.match(TOOL_GUIDE.start_work, /core_log, data_folder_warning, plugin_notes and ai_servers appear only when they apply, each with a note on what to do/);
    const r = (await startWork(ai, { client: 'codex' })) as unknown as { core_log?: { path: string; read_command: string; note: string } };
    assert.deepEqual(r.core_log, coreLogFor(file));
    assert.deepEqual(Object.keys(r.core_log!).sort(), ['note', 'path', 'read_command'], '칸은 셋뿐이다');
    assert.match(r.core_log!.read_command, process.platform === 'win32' ? /^Get-Content ".+core\.log" -Tail 40 -Encoding UTF8$/ : /^tail -n 40 ".+core\.log"$/);
    await ai.close();
  } finally {
    await logged.close();
  }
  const plain = await core();
  try {
    const ai = await plain.connect(plain.aiKey);
    const r = (await startWork(ai, { client: 'codex' })) as unknown as Record<string, unknown>;
    assert.equal('core_log' in r, false, '앞에서 켠 코어와 aic 없이 켠 코어는 기록 파일이 없다');
    await ai.close();
  } finally {
    await plain.close();
  }
});

test('GET /api/home: 작업마다 종류와 마지막으로 고친 때가 있고, 종류는 자주 쓰는 것이 앞에 온다', async () => {
  const c = await core();
  try {
    const empty = await c.json('/api/home');
    assert.equal(empty.ok, true);
    assert.deepEqual(empty.documents, []);
    assert.deepEqual(empty.plugins.map((p: { package: string; used: number }) => [p.package, p.used]).sort(), [[story.manifest.id, 0], [tree.manifest.id, 0]].sort());
    assert.equal(empty.ai.connectedAt, null);
    assert.deepEqual(empty.features, { workExport: true, stop: false, openFolder: false, workFolder: false, pickFolder: false });
    assert.ok(!JSON.stringify(empty).includes(c.humanKey) && !JSON.stringify(empty).includes(c.aiKey));
    // 코어의 버전(rawdev 2026-12-16 "설정에 버전 보이게 해"). 버전을 주지 않은 코어(소스로 켠 코어)는 null 이다
    assert.equal(empty.version, null);

    const a = await c.post('/api/documents', { title: '트리 하나', plugin: tree.manifest.id });
    await c.post('/api/documents', { title: '이야기', plugin: story.manifest.id });
    await c.post('/api/documents', { title: '트리 둘', plugin: tree.manifest.id });
    const home = await c.json('/api/home');
    assert.deepEqual(home.documents.map((d: { title: string; plugin: string; storage: string }) => [d.title, d.plugin, d.storage]), [
      ['트리 하나', tree.manifest.id, 'Default'],
      ['이야기', story.manifest.id, 'Default'],
      ['트리 둘', tree.manifest.id, 'Default'],
    ]);
    assert.equal(home.documents[0].id, a.documentId);
    assert.match(home.documents[0].changedAt, /^\d{4}-\d\d-\d\dT/);
    assert.deepEqual(home.plugins.map((p: { package: string; used: number }) => [p.package, p.used]), [
      [tree.manifest.id, 2],
      [story.manifest.id, 1],
    ]);
    // icon 은 대표 아이콘의 경로이거나 null 이다(036 16절). 화면이 /plugin/<package>/<icon> 으로 읽는다
    for (const p of home.plugins as Array<{ icon: string | null }>) assert.ok(p.icon === null || /^ui\/[\w.-]+\.svg$/.test(p.icon), String(p.icon));
    // 저장소 목록만 주고 켠 코어(시험)는 폴더를 모른다. 폴더 경로는 저장소 목록(StorageCatalog)이 있는 코어가 사람 키에만 싣는다(032 35.5절)
    assert.deepEqual(home.storages, [{ name: 'Default', kind: 'sqlite', isDefault: true, open: true, folder: null }]);
    assert.deepEqual((await c.json('/api/home', c.aiKey)).storages, [{ name: 'Default', kind: 'sqlite', isDefault: true, open: true }], 'AI 키에는 폴더 칸이 없다');

    // AI 가 MCP 세션을 열면 연결한 때가 적힌다
    const ai = await c.connect(c.aiKey);
    await ai.listTools();
    let at = null;
    for (let i = 0; i < 50 && !at; i++) {
      await new Promise((r) => setTimeout(r, 20));
      at = (await c.json('/api/home')).ai.connectedAt;
    }
    assert.match(at, /^\d{4}-\d\d-\d\dT/);
    await ai.close();
  } finally {
    await c.close();
  }
});

test('GET /api/home: 코어의 버전을 싣는다. AI 키에도 같다(설정의 버전 줄, rawdev 2026-12-16)', async () => {
  const c = await core({ version: '1.24.0' });
  try {
    assert.equal((await c.json('/api/home')).version, '1.24.0');
    assert.equal((await c.json('/api/home', c.aiKey)).version, '1.24.0');
  } finally {
    await c.close();
  }
});

test('GET /api/documents/<id>/export: 사람 키로만 작업 하나를 내려받고, 그 파일을 다시 올리면 사본으로 들어온다', async () => {
  const c = await core();
  try {
    const made = await c.post('/api/documents', { title: '옮길 / 작업?', plugin: tree.manifest.id });
    await c.post('/api/documents', { title: '남는 작업', plugin: story.manifest.id });
    const id = encodeURIComponent(made.documentId);
    assert.equal((await c.call(`/api/documents/${id}/export`, c.aiKey)).status, 403, 'AI 키로는 내보내지 못한다');
    const res = await c.call(`/api/documents/${id}/export`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/vnd.sqlite3');
    assert.equal(decodeURIComponent(res.headers.get('x-aic-title') ?? ''), '옮길 / 작업?');
    assert.equal(res.headers.get('x-aic-missing'), '0');
    // 파일 이름에 쓰지 못하는 글자는 바꾼다
    assert.match(decodeURIComponent(res.headers.get('content-disposition') ?? ''), /filename\*=UTF-8''aic-옮길 _ 작업_-\d{8}\.sqlite/);
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.equal(bytes.subarray(0, 15).toString('latin1'), 'SQLite format 3');

    const none = await c.json('/api/documents/doc-none/export');
    assert.equal(none.ok, false);
    assert.match(none.summary, /is not in this storage/);

    // 옛 화면과 명령이 보내는 옛 기본 저장소 이름("기본")도 기본 저장소다(999 4.2절)
    const upload = (check: boolean) => c.json(`/api/storages/${encodeURIComponent('기본')}/import${check ? '?check=1' : ''}`, c.humanKey, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(bytes) });
    const plan = await upload(true);
    assert.equal(plan.ok, true, JSON.stringify(plan));
    assert.deepEqual(plan.result.works.map((w: { title: string; renamed: boolean; newId: boolean }) => [w.title, w.renamed, w.newId]), [['옮길 / 작업? (imported)', true, true]]);
    assert.deepEqual(plan.result.plugins.map((p: { plugin: string }) => p.plugin), [tree.manifest.id], '그 작업이 쓰는 플러그인만 든다');
    assert.equal(await c.storage.documentCount(), 2, '확인만 하면 넣지 않는다');
    await upload(false);
    const home = await c.json('/api/home');
    // 사본은 만든 때가 원래 작업과 같아 목록의 차례는 정해져 있지 않다. 무엇이 있는지만 본다
    assert.deepEqual(home.documents.map((d: { title: string; plugin: string }) => `${d.title}|${d.plugin}`).sort(), [`남는 작업|${story.manifest.id}`, `옮길 / 작업?|${tree.manifest.id}`, `옮길 / 작업? (imported)|${tree.manifest.id}`].sort());
  } finally {
    await c.close();
  }
});

test('GET /api/documents/<id>/export?bundle=1: 안내 파일과 작업 파일과 결과물을 담은 zip 을 내려받고, 그 zip 을 올리면 확인한 뒤 사본으로 들어온다', async () => {
  const c = await core();
  try {
    const made = await c.post('/api/documents', { title: '묶을 작업', plugin: tree.manifest.id });
    const id = encodeURIComponent(made.documentId);
    assert.equal((await c.call(`/api/documents/${id}/export?bundle=1`, c.aiKey)).status, 403, 'AI 키로는 내보내지 못한다');
    const res = await c.call(`/api/documents/${id}/export?bundle=1`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/zip');
    assert.match(decodeURIComponent(res.headers.get('content-disposition') ?? ''), /filename\*=UTF-8''aic-묶을 작업-\d{8}\.zip/);
    assert.deepEqual([res.headers.get('x-aic-outputs'), res.headers.get('x-aic-skipped'), res.headers.get('x-aic-missing')], ['0', '0', '0']);
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.equal(bytes.readUInt32LE(0), 0x04034b50, 'zip 의 첫 머리');
    const dir = tmp();
    try {
      const zip = path.join(dir, 'bundle.zip');
      fs.writeFileSync(zip, bytes);
      assert.deepEqual((await listZip(zip)).map((e) => e.name), ['README.txt', 'work.sqlite'], '결과물이 없으면 outputs/ 가 없다');
      assert.match((await readZipEntry(zip, 'README.txt')).toString('utf8'), /^AIC work: "묶을 작업"\n/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    // 묻지 않으면 지금처럼 SQLite 파일이다(옛 aic 명령)
    assert.equal((await c.call(`/api/documents/${id}/export`)).headers.get('content-type'), 'application/vnd.sqlite3');

    const upload = (check: boolean) => c.json(`/api/storages/${encodeURIComponent('Default')}/import${check ? '?check=1' : ''}`, c.humanKey, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(bytes) });
    const plan = await upload(true);
    assert.equal(plan.ok, true, JSON.stringify(plan));
    assert.deepEqual(plan.result.works.map((w: { title: string; renamed: boolean }) => [w.title, w.renamed]), [['묶을 작업 (imported)', true]]);
    assert.equal(await c.storage.documentCount(), 1, '확인만 하면 넣지 않는다');
    const done = await upload(false);
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.equal(await c.storage.documentCount(), 2);
    // zip 이지만 work.sqlite 가 없는 파일은 까닭과 함께 거절한다
    const empty = Buffer.alloc(22);
    empty.writeUInt32LE(0x06054b50, 0);
    const refused = await c.json(`/api/storages/${encodeURIComponent('Default')}/import?check=1`, c.humanKey, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(empty) });
    assert.deepEqual([refused.ok, refused.error], [false, 'INVALID_INPUT']);
    assert.match(refused.summary, /The zip has no work\.sqlite/);
    // 화면은 reason 으로 고른 언어의 글을 만든다. zip 의 검사 글은 여럿이라 까닭 하나로 알린다(999 4.2절)
    assert.equal(refused.reason, 'zip_damaged');
    // 저장소 파일이 아닌 파일과 없는 저장소도 까닭이 있다
    const junk = await c.json(`/api/storages/Default/import?check=1`, c.humanKey, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(Buffer.from('not a database at all')) });
    assert.deepEqual([junk.ok, junk.reason], [false, 'not_aic_file']);
    const nowhere = await c.json(`/api/storages/${encodeURIComponent('없는 저장소')}/import?check=1`, c.humanKey, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(empty) });
    assert.deepEqual([nowhere.ok, nowhere.reason, nowhere.details], [false, 'not_listed', { name: '없는 저장소' }]);
  } finally {
    await c.close();
  }
});

test('POST /api/stop: 사람 키로만 받고, 끄는 방법을 준 코어만 받는다', async () => {
  let asked = 0;
  const c = await core({ requestStop: () => (asked += 1) });
  try {
    assert.equal((await c.call('/api/stop', c.aiKey, { method: 'POST' })).status, 403);
    assert.equal((await c.call('/api/stop')).status, 405);
    assert.equal(asked, 0);
    assert.deepEqual(await c.json('/api/stop', c.humanKey, { method: 'POST' }), { ok: true });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(asked, 1);
    assert.equal((await c.json('/api/home')).features.stop, true);
  } finally {
    await c.close();
  }
  const plain = await core();
  try {
    assert.equal((await plain.call('/api/stop', plain.humanKey, { method: 'POST' })).status, 404);
  } finally {
    await plain.close();
  }
});

test('GET /api/process: 코어가 자기 프로세스 번호를 사람 키로만 알린다(aic stop 이 낡은 run.json 의 번호로 신호를 보내지 않게 견준다)', async () => {
  const c = await core();
  try {
    assert.deepEqual(await c.json('/api/process'), { ok: true, pid: process.pid });
    assert.equal((await c.call('/api/process', c.aiKey)).status, 403);
    assert.equal((await c.call('/api/process', 'f'.repeat(64))).status, 401);
  } finally {
    await c.close();
  }
});
