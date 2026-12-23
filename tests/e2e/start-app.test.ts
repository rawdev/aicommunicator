// 시작 창(start-app.md)의 코어 쪽. 여는 주소의 모양, 이 컴퓨터의 사람만 부르는 것, 고른 앱을 기억하는 것, AI 가 start_work 를 부른 것을 아는 것, 화면 글의 영어
// 사전을 본다. 앱을 열고 찾는 함수는 바꿔 넣는다. 실제 앱을 열지 않는다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { START_LINE } from '../../packages/core/src/host/start-guide.ts';
import { codexChatAddress, newChatAddress, startLine, type StartApp } from '../../packages/core/src/launch/address.ts';
import { startAppOf, type StartAppState } from '../../packages/core/src/launch/launch.ts';
import type { CodexSent } from '../../packages/core/src/launch/notices.ts';
import { readSettings, writeSettings } from '../../packages/core/src/settings/language.ts';
import { runner, story } from '../conformance/helpers.ts';
import { choose } from './start-helper.ts';

const THREAD = '0199A6B1-7c3d-7000-8000-00000000abcd';
let data: string;
let storage: Storage;
let server: CoreServer;
let humanKey: string;
let aiKey: string;
let apps: Record<StartApp, StartAppState>;
const opened: string[] = [];
/** Codex 에 넣은 것과, 다음에 넣은 결과. */
const put: Array<[string, string | undefined]> = [];
let putResult: CodexSent = 'sent';
/** 화면을 브라우저로 연 수. */
let screensOpened = 0;
const registered: StartApp[] = [];
const clients: Client[] = [];

before(async () => {
  data = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-start-app-'));
  storage = await openStorage(`sqlite:${path.join(data, 'aic.sqlite')}`);
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  humanKey = await auth.issue(HUMAN_ID);
  aiKey = await auth.issue(AI_ID);
  apps = { claude: { installed: true, registered: true, route: 'claude-code' }, chatgpt: { installed: true, registered: false, route: 'codex' } };
  server = await startCoreServer({
    engine: new Engine(storage, runner, new Map([[story.manifest.id, story]])),
    auth,
    plugins: new Map([[story.manifest.id, story]]),
    port: 0,
    data,
    session: { openScreen: () => ((screensOpened += 1), true) },
    launch: {
      apps: async () => structuredClone(apps),
      register: async (app) => {
        registered.push(app);
        apps[app].registered = true;
        return { ok: true, output: 'done' };
      },
      open: (address) => (opened.push(address), true),
      codexChats: async () => [{ id: THREAD.toLowerCase(), title: '여행 계획', updatedAt: null }],
      sendCodex: async (thread, document) => (put.push([thread, document]), putResult),
    },
  });
});

after(async () => {
  for (const c of clients) await c.close();
  await server.close();
  await storage.close();
  fs.rmSync(data, { recursive: true, force: true });
});

async function call(p: string, body?: unknown, key = humanKey): Promise<{ status: number; body: any }> {
  const res = await fetch(`${server.url}/api/launch${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: await res.json() };
}

async function chat(name: string): Promise<Client> {
  const c = new Client({ name, version: '1.0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  clients.push(c);
  return c;
}
const tool = async (c: Client, name: string, args: Record<string, unknown>) => JSON.parse(((await c.callTool({ name, arguments: args })).content as Array<{ text: string }>)[0].text) as Record<string, unknown>;

test('여는 주소는 정해 둔 모양뿐이고, 글의 특수 글자는 모두 바뀐 글자로 들어간다', () => {
  const text = encodeURIComponent(START_LINE);
  assert.equal(newChatAddress('claude-code'), `claude://code/new?q=${text}`);
  assert.equal(newChatAddress('claude-chat'), `claude://claude.ai/new?q=${text}`);
  assert.equal(newChatAddress('claude-cli'), `claude-cli://open?q=${text}`);
  assert.equal(newChatAddress('codex'), `codex://new?prompt=${text}`);
  // 저장소 이름이 앞에 붙은 작업 id 에 셸이 읽는 글자가 있어도 주소에는 그대로 나오지 않는다
  const odd = newChatAddress('codex', `a'b" & %PATH% | 가/doc-1`);
  assert.match(odd, /^codex:\/\/new\?prompt=[A-Za-z0-9%._-]+$/);
  assert.equal(decodeURIComponent(odd.split('prompt=')[1]), startLine(`a'b" & %PATH% | 가/doc-1`));
  assert.equal(codexChatAddress(THREAD), `codex://threads/${THREAD.toLowerCase()}`);
  for (const bad of ['', 'x', `${THREAD}/../new`, `${THREAD}?prompt=hi`, null, 3]) assert.equal(codexChatAddress(bad), null, String(bad));
});

test('start_work 를 부른 앱은 AI 가 적은 대화창으로 가르고, 모르는 대화창이면 앱의 이름으로 가른다', () => {
  assert.equal(startAppOf('codex', 'x'), 'chatgpt');
  assert.equal(startAppOf('claude-desktop', 'x'), 'claude');
  assert.equal(startAppOf('other', 'codex-mcp-client'), 'chatgpt');
  assert.equal(startAppOf('other', 'claude-ai'), 'claude');
  assert.equal(startAppOf('gemini-cli', 'gemini'), null);
});

test('AI 키는 어느 주소도 부르지 못한다', async () => {
  const before = opened.length;
  for (const [p, body] of [['', undefined], ['/state', undefined], ['/codex-chats', undefined], ['/open', { app: 'claude' }], ['/send', { app: 'chatgpt', chat: THREAD }], ['/register', { app: 'chatgpt' }], ['/choice', { choice: 'both' }]] as const) {
    const r = await call(p, body, aiKey);
    assert.equal(r.body.reason, 'person_only', p);
    assert.equal(r.body.ok, false, p);
  }
  assert.equal(opened.length, before);
  assert.deepEqual(registered, []);
});

test('다른 컴퓨터의 사람 키는 local_only 로 거절한다', async () => {
  const res = await fetch(`${server.url}/api/participants`, { method: 'POST', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'human', name: 'Pia' }) });
  const remote = ((await res.json()) as { key: string }).key;
  for (const [p, body] of [['', undefined], ['/state', undefined], ['/codex-chats', undefined], ['/open', { app: 'claude' }], ['/send', { app: 'chatgpt', chat: THREAD }], ['/register', { app: 'chatgpt' }]] as const) {
    const r = await call(p, body, remote);
    assert.equal(r.status, 403, p);
    assert.equal(r.body.reason, 'local_only', p);
  }
});

test('고른 앱을 settings.json 에 적고 다른 설정은 그대로 둔다', async () => {
  writeSettings(data, { language: 'en' });
  assert.equal((await call('')).body.choice, null);
  assert.equal((await call('/choice', { choice: 'both' })).status, 200);
  assert.equal((await call('')).body.choice, 'both');
  assert.deepEqual(readSettings(data), { language: 'en', startApp: 'both' });
  assert.equal((await call('/choice', { choice: 'gemini' })).body.reason, 'launch_choice');
});

test('새 대화를 연다. 화면이 준 주소와 없는 작업은 받지 않고, 앱이 없으면 열지 않는다', async () => {
  opened.length = 0;
  assert.equal((await call('/open', { app: 'claude' })).body.opened, true);
  assert.deepEqual(opened, [newChatAddress('claude-code')]);
  opened.length = 0;
  assert.equal((await call('/open', { app: 'file:///x' })).body.reason, 'launch_app');
  assert.equal((await call('/open', { app: 'chatgpt', chat: THREAD })).body.reason, 'launch_chat');
  assert.equal((await call('/open', { app: 'claude', document: 'doc-999' })).body.reason, 'launch_work');
  apps.claude.route = null;
  assert.equal((await call('/open', { app: 'claude' })).body.opened, false);
  apps.claude.route = 'claude-code';
  assert.deepEqual(opened, []);
  assert.deepEqual((await call('/codex-chats')).body.chats.map((c: { title: string }) => c.title), ['여행 계획']);
});

test('전에 쓰던 Codex 대화는 마지막에 준 목록에 있는 것에만 넣고, 넣은 뒤 앱에서 연다', async () => {
  const id = THREAD.toLowerCase();
  await call('/codex-chats');
  opened.length = 0;
  put.length = 0;
  for (const [body, reason] of [
    [{ app: 'chatgpt', chat: '0199a6b1-7c3d-7000-8000-00000000abce' }, 'launch_chat'],
    [{ app: 'chatgpt', chat: 'codex://new?prompt=x' }, 'launch_chat'],
    [{ app: 'claude', chat: THREAD }, 'launch_chat'],
    [{ app: 'chatgpt', chat: 3 }, 'launch_chat'],
    [{ app: 'chatgpt', ref: 'x' }, 'launch_chat'],
    [{ app: 'chatgpt' }, 'launch_chat'],
    [{ app: 'chatgpt', chat: THREAD, document: 'doc-999' }, 'launch_work'],
    [{ app: 'x', chat: THREAD }, 'launch_app'],
  ] as const) {
    const r = await call('/send', body);
    assert.deepEqual([r.body.ok, r.body.reason], [false, reason], JSON.stringify(body));
  }
  assert.deepEqual([put, opened], [[], []]);
  for (const result of ['not_sent', 'unsure', 'sent'] as const) {
    putResult = result;
    const { body } = await call('/send', { app: 'chatgpt', chat: THREAD });
    assert.deepEqual([body.sent, body.opened], [result, true]);
  }
  assert.equal((await call('/send', { app: 'chatgpt', chat: THREAD })).body.sent, 'already');
  assert.deepEqual(put, Array(3).fill([id, undefined]));
  assert.deepEqual(opened, Array(4).fill(`codex://threads/${id}`));
});

test('등록은 사람이 누를 때만 하고, 되었는지는 다시 본 것으로 답한다', async () => {
  assert.deepEqual(registered, []);
  const r = await call('/register', { app: 'chatgpt' });
  assert.equal(r.body.registered, true);
  assert.equal(r.body.apps.chatgpt.registered, true);
  assert.deepEqual(registered, ['chatgpt']);
});

test('start_work 를 부른 때와 그 뒤에 연 작업을 앱마다 알리고, 둘째 앱의 한 줄에 그 작업을 넣는다', async () => {
  const before = (await call('/state')).body;
  assert.deepEqual(before.connected, { claude: null, chatgpt: null });
  const claude = await chat('claude-code');
  assert.equal((await call('/state')).body.connected.claude, null, '연결만 한 것은 시작한 것이 아니다');
  await tool(claude, 'start_work', { client: 'claude-code' });
  const started = (await call('/state')).body.connected;
  assert.ok(started.claude.at >= before.now);
  assert.equal(started.claude.work, null);
  assert.equal(started.chatgpt, null);

  const made = await choose(server.url, humanKey, await tool(claude, 'create_document', { title: '비밀 제목', plugin: story.manifest.id }));
  assert.equal(made.ok, true, JSON.stringify(made));
  await claude.callTool({ name: 'read_changes', arguments: { document: made.documentId } });
  const work = (await call('/state')).body.connected.claude.work;
  assert.deepEqual(work, { id: made.documentId, title: '비밀 제목', line: startLine(made.documentId) });

  opened.length = 0;
  await call('/open', { app: 'chatgpt', document: made.documentId });
  assert.equal(opened[0], newChatAddress('codex', made.documentId));
  const text = decodeURIComponent(opened[0]);
  assert.ok(text.includes(made.documentId) && !text.includes('비밀'), text);
  assert.ok(!text.includes(humanKey) && !text.includes(aiKey));
});

test('앱 하나를 고른 시작 창은 그 앱에게만 열린 화면이다. 다른 앱이 시작하면 작업 화면을 따로 연다', async () => {
  const listen = async (query: string) => {
    const stop = new AbortController();
    const res = await fetch(`${server.url}/api/events${query}`, { headers: { authorization: `Bearer ${humanKey}` }, signal: stop.signal });
    void res.body!.pipeTo(new WritableStream()).catch(() => undefined);
    return () => stop.abort();
  };
  const [claude, codex, gemini] = [await chat('claude-code'), await chat('codex-mcp-client'), await chat('gemini-cli')];
  const start = async (c: Client, client: string) => (await tool(c, 'start_work', { client })).screen;
  screensOpened = 0;
  const close = await listen('?start=claude');
  assert.deepEqual([await start(claude, 'claude-code'), await start(codex, 'codex'), await start(gemini, 'other')], ['already_open', 'opened', 'opened']);
  assert.equal(screensOpened, 2);
  const work = await listen('');
  assert.equal(await start(codex, 'codex'), 'already_open', '작업 화면이 열려 있으면 누구에게나 열린 것이다');
  work();
  close();
});

test('자주 묻는 /state 는 저장소의 작업 목록을 다시 읽지 않고, 읽지 못해도 답한다. 모르는 작업이 생기면 읽는다', async (t) => {
  const claude = await chat('claude-code');
  await tool(claude, 'start_work', { client: 'claude-code' });
  await call('');
  let reads = 0;
  let broken = false;
  const real = storage.listDocuments.bind(storage);
  storage.listDocuments = async () => {
    reads += 1;
    if (broken) throw new Error('끊긴 DB');
    return real();
  };
  t.after(() => { storage.listDocuments = real; });
  for (let i = 0; i < 5; i += 1) assert.equal((await call('/state')).status, 200);
  assert.equal(reads, 0);

  const made = await choose(server.url, humanKey, await tool(claude, 'create_document', { title: '새 작업', plugin: story.manifest.id }));
  await claude.callTool({ name: 'read_changes', arguments: { document: made.documentId } });
  broken = true;
  const down = await call('/state');
  assert.deepEqual([down.status, down.body.connected.claude.work], [200, null]);
  broken = false;
  assert.equal((await call('/state')).body.connected.claude.work.title, '새 작업');
  reads = 0;
  await call('/state');
  assert.equal(reads, 0);

  assert.equal((await call('/state')).body.connected.claude.open, true);
  await (claude.transport as StreamableHTTPClientTransport).terminateSession();
  assert.equal((await call('/state')).body.connected.claude.open, false, '닫힌 대화는 이어 쓸 수 없다');
});

test('시작 창의 파일을 주고, 화면의 한국어 글은 모두 t() 를 지나 영어 사전에 있다. 쓰지 않는 글은 사전에 없다', async () => {
  for (const f of ['start.html', 'start.js', 'start-lang-en.js']) assert.equal((await fetch(`${server.url}/${f}`)).status, 200, f);
  const dir = new URL('../../packages/host-ui/src/', import.meta.url);
  const js = fs.readFileSync(new URL('start.js', dir), 'utf8');
  const box: { AIC_START_EN?: Record<string, string> } = {};
  vm.runInNewContext(fs.readFileSync(new URL('start-lang-en.js', dir), 'utf8'), box);
  const dictionary = box.AIC_START_EN!;
  const code = js.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const used = new Set([...code.matchAll(/\bt\('([^']+)'/g)].map((m) => m[1]));
  assert.ok(used.size > 40);
  assert.deepEqual([...used].filter((k) => !(k in dictionary)), []);
  assert.deepEqual(Object.keys(dictionary).filter((k) => !used.has(k)), []);
  assert.deepEqual(code.replace(/\bt\('[^']+'/g, '').match(/[가-힣]+/g), null, 't() 를 지나지 않는 한국어');
  for (const [ko, en] of Object.entries(dictionary)) {
    assert.ok(!/[가-힣]/.test(en), en);
    assert.deepEqual([...ko.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort().filter((v, i, a) => a.indexOf(v) === i), [...en.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort().filter((v, i, a) => a.indexOf(v) === i), ko);
  }
});
